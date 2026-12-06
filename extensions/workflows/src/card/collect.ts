import {
  describeThrown,
  diffGitPath,
  diffHeaderPath,
  err,
  fromPromise,
  keyedCall,
  ok,
  problem,
  RunEvidence,
  type CallFailure,
  type EvidenceProvider,
  type EvidenceRequest,
  type Problem,
  type Result,
  type Sandbox,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { createHash } from 'node:crypto';
import { errors } from '../error';
import type { CardPorts, TreeFacts } from '../shared/ports';
import { seenLimit, type EvidenceEntry, type Drafted, type Reviewed } from '../shared/state';
import { collectSeconds } from './catalog';

/** How long a provider may take to tell whether it draws with the paths a push changed, at most. */
const drawsMilliseconds = 5_000;

/** The longest changed path whose digest is kept. */
const seenPathLimit = 1000;

/** Why a provider's evidence is missing. */
type Missing = Pick<Problem, 'code' | 'message'>;

/** What a provider answered: its evidence, its own failure, or that it threw or was late. */
type Answer = Result<RunEvidence, Missing>;

/** How much of its time a provider may use before its signal fires, so it can still hand over what it has. */
const warned = 0.9;

/**
 * Asks one provider within its time. Its signal fires a little before the end, so it can still give what it has. A throw becomes its failure, and an answer past its time is never used; a provider that ignores its signal is left behind.
 * @param mount The provider's mount.
 * @param provider The provider.
 * @param request What it is asked about.
 * @param milliseconds How long it may take.
 * @param open Opens the sandbox of its programs, closed once it answered or ran out of time.
 * @param step The step that asks, so a provider another step left running is never taken for this one's.
 * @returns Its answer.
 */
async function answerOf(
  mount: string,
  provider: EvidenceProvider,
  request: Omit<EvidenceRequest, 'sandbox'>,
  milliseconds: number,
  open: (signal: AbortSignal) => Sandbox & AsyncDisposable,
  step: string,
): Promise<Answer> {
  const ended = AbortSignal.any([request.signal, AbortSignal.timeout(milliseconds)]);
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(Math.floor(milliseconds * warned)),
  ]);
  await using sandbox = open(ended);
  const call = async (): Promise<Answer> => {
    const given = await fromPromise(
      async (): Promise<Answer> => {
        const answer = await provider.collect({
          ...request,
          signal,
          sandbox: { run: sandbox.run },
        });
        return answer.ok ? answer : err(answer.error);
      },
      (thrown) =>
        problem(errors, 'error_evidence_threw', { mount, reason: describeThrown(thrown) }),
    );
    return given.ok ? given.value : given;
  };
  return await keyedCall(`evidence:${request.runId}:${step}:${mount}`, ended, call, {
    outcome: err(problem(errors, 'error_evidence_late', { mount })),
    late: () => undefined,
    busy: () => undefined,
    afterEarlier: false,
  });
}

/**
 * Keeps a provider's files with the public names of its images; a failure, an answer outside the contract, or files that cannot be kept leave only the failure's code, and the host hears why.
 * @param ports The ports.
 * @param context The step's context.
 * @param mount The provider's mount.
 * @param answer The provider's answer.
 * @param take The head it was taken again at, undefined for the first time.
 * @returns The provider's entry.
 */
async function entryOf(
  ports: Pick<CardPorts, 'keep' | 'missed'>,
  context: StepContext,
  mount: string,
  answer: Answer,
  take: string | undefined,
): Promise<EvidenceEntry> {
  const missing = (failure: Missing): EvidenceEntry => {
    ports.missed(context, mount, failure);
    return { mount, failure: failure.code };
  };
  if (!answer.ok) return missing(answer.error);
  const parsed = RunEvidence.safeParse(answer.value);
  if (!parsed.success) {
    const found = problem(errors, 'error_evidence_invalid', {
      mount,
      reason: parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || '(value)'}: ${issue.message}`)
        .join('; '),
    });
    return missing(found);
  }
  const kept = await ports.keep(context, mount, parsed.data.files, take);
  if (!kept.ok) return missing(kept.error);
  const files = parsed.data.files.map((entry) => entry.name);
  const images = Object.keys(kept.value).length === 0 ? {} : { images: kept.value };
  const taken = take === undefined ? {} : { take };
  return { mount, section: parsed.data.section, files, ...images, ...taken };
}

/** What the providers are asked to show: the state whose checkout holds the change, the paths it touched, and the head it is taken again at, if it is not the first time. */
interface Shown {
  readonly state: Pick<z.infer<typeof Reviewed>, 'project' | 'slot'>;
  readonly changedPaths: readonly string[];
  readonly take?: string;
}

/**
 * Asks every mounted evidence provider what it shows about the change: each one's files go to the run's folder and its section to the pull request body. A provider that fails, throws, takes longer than its time, answers outside the contract, or whose files cannot be kept leaves a one-line note instead, and never stops the pull request. Each provider may take an even share of the time left, so one cannot use up the time of those after it.
 * shortcut: the providers run one after another within the step's one call and get no variables; a provider that needs the slot's variables, as the stack screenshots do, builds them itself.
 * @param ports The ports.
 * @param context The step's context.
 * @param shown What they are asked to show.
 * @param signal Stops the providers.
 * @param seconds How long the providers may take together.
 * @returns Each provider's entry.
 */
async function askedAll(
  ports: Pick<CardPorts, 'evidence' | 'keep' | 'missed' | 'sandbox'>,
  context: StepContext,
  { state, changedPaths, take }: Shown,
  signal: AbortSignal,
  seconds: number,
): Promise<EvidenceEntry[]> {
  const request = {
    runId: context.runId,
    repository: state.project.repository,
    checkout: state.slot.path,
    changedPaths,
    variables: {},
    signal,
  };
  const ends = performance.now() + seconds * 1000;
  const evidence: EvidenceEntry[] = [];
  for (const [mount, provider] of ports.evidence) {
    const share = Math.max(0, ends - performance.now()) / (ports.evidence.size - evidence.length);
    const settings = state.project.extensions?.[mount] ?? {};
    const asked = { ...request, settings };
    const answer = await answerOf(
      mount,
      provider,
      asked,
      Math.floor(share),
      (ended) => ports.sandbox(state.slot, changedPaths, ended),
      context.step,
    );
    evidence.push(await entryOf(ports, context, mount, answer, take));
  }
  return evidence;
}

/**
 * Collects the evidence of the change, after the checks passed and the review ended, before the verifier reads it.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed or vetted state; one that already has its evidence is left as it is.
 * @param signal Stops the providers.
 * @param seconds How long the providers may take together.
 * @param take The commit the checkout holds, which each entry names, none for a change not committed yet.
 * @returns The state with each provider's entry, or the state as it was when no provider is mounted or the evidence is there.
 */
export async function collected<State extends z.infer<typeof Reviewed>>(
  ports: Pick<CardPorts, 'evidence' | 'keep' | 'missed' | 'sandbox'>,
  context: StepContext,
  state: State,
  signal: AbortSignal,
  seconds: number = collectSeconds,
  take?: string,
): Promise<Result<State, CallFailure>> {
  if (ports.evidence.size === 0 || state.evidence !== undefined) return ok(state);
  const changedPaths = state.rounds.at(-1)?.changedPaths ?? state.plan.paths;
  const shown = take === undefined ? { state, changedPaths } : { state, changedPaths, take };
  const evidence = await askedAll(ports, context, shown, signal, seconds);
  return ok({ ...state, evidence });
}

/**
 * Tells the host that no provider could be asked again, since the change could not be read.
 * @param ports The ports.
 * @param context The step's context.
 * @param failure Why it could not be read.
 * @returns An entry with the code for each provider.
 */
export function unread(
  ports: Pick<CardPorts, 'evidence' | 'missed'>,
  context: StepContext,
  failure: CallFailure,
): EvidenceEntry[] {
  return [...ports.evidence.keys()].map((mount) => {
    const found = problem(errors, 'error_evidence_unread', { mount, reason: failure.kind });
    ports.missed(context, mount, found);
    return { mount, failure: found.code };
  });
}

/**
 * Tells whether the pictures the body shows may no longer show the head: a head they were not taken at or checked against, or, for a state stored before that was kept, any push since the pull request opened.
 * @param state The drafted state.
 * @returns True when they may not.
 */
export function stale(state: z.infer<typeof Drafted>): boolean {
  if (state.shown !== undefined) return state.shown !== state.head;
  return state.repairs > 0 || state.catchUp.count > 0 || state.handed !== undefined;
}

/**
 * Names the path one section of a git diff is about: from its `diff --git` line when both sides agree, else from its `+++` or `---` line, quoted or not.
 * @param section The section, from its `diff --git` line to the next.
 * @returns The path, or undefined when the section names none for sure.
 */
function sectionPath(section: string): string | undefined {
  const lines = section.split('\n');
  const hunk = lines.findIndex((line) => line.startsWith('@@'));
  const header = hunk === -1 ? lines : lines.slice(0, hunk);
  const named = (mark: string) => header.find((line) => line.startsWith(mark));
  return (
    diffGitPath(lines[0] ?? '') ??
    diffHeaderPath(named('+++ ') ?? '') ??
    diffHeaderPath(named('--- ') ?? '')
  );
}

/**
 * Digests what the change does to each changed path against its base, so a later digest tells which paths the pushes between changed; a new base, as a catch-up merges, changes every digest, since the base can change what any page shows.
 * @param tree The tree against its base.
 * @param base The base commit.
 * @returns Each changed path's digest, or undefined when one cannot be proven: a path with no section of its own, one too long to keep, or more paths than are kept.
 */
export function seenOf(tree: TreeFacts, base: string): Record<string, string> | undefined {
  if (tree.changed.length > seenLimit) return undefined;
  const sections = new Map<string, string>();
  for (const section of tree.text.split(/^(?=diff --git )/m)) {
    const path = sectionPath(section);
    if (path !== undefined) sections.set(path, section);
  }
  const digests: Record<string, string> = {};
  for (const path of tree.changed) {
    const own = sections.get(path);
    if (own === undefined || path.length > seenPathLimit) return undefined;
    digests[path] = createHash('sha256').update(`${base}\n${own}`).digest('hex').slice(0, 16);
  }
  return digests;
}

/**
 * Names the paths whose change differs between two digests: changed again, newly changed or put back.
 * @param before The digests when the pictures were taken or checked.
 * @param now The digests now.
 * @returns The paths.
 */
function touched(
  before: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>,
): string[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...paths].filter((path) => before[path] !== now[path]);
}

/**
 * Tells whether any provider may draw with one of the paths; a provider that cannot tell may.
 * @param ports The ports.
 * @param change The checkout and the paths.
 * @param milliseconds How long each provider may take to tell.
 * @returns True when one may.
 */
async function drawnWith(
  ports: Pick<CardPorts, 'evidence'>,
  change: { readonly checkout: string; readonly paths: readonly string[] },
  milliseconds: number,
): Promise<boolean> {
  if (change.paths.length === 0) return false;
  for (const provider of ports.evidence.values())
    if (await mayDraw(provider, change, milliseconds)) return true;
  return false;
}

/**
 * Asks one provider whether it may draw with the paths, within its time; a provider that cannot tell, throws or answers too late may.
 * @param provider The provider.
 * @param change The checkout and the paths.
 * @param milliseconds How long it may take.
 * @returns True when it may.
 */
async function mayDraw(
  provider: EvidenceProvider,
  change: { readonly checkout: string; readonly paths: readonly string[] },
  milliseconds: number,
): Promise<boolean> {
  const { draws } = provider;
  if (draws === undefined) return true;
  const late = AbortSignal.timeout(milliseconds);
  const timedOut = new Promise<undefined>((resolve) => {
    late.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  const told = await Promise.race([fromPromise(() => draws(change), describeThrown), timedOut]);
  return told === undefined || !told.ok || told.value;
}

/**
 * Names the head the first pictures show once the pull request opened on it, and keeps what the change does to each path there, so a later push that changes nothing they draw with keeps them. A tree that cannot be read keeps no digest, so the next push takes them again.
 * @param ports The ports.
 * @param state The committed state with its first evidence.
 * @param signal Stops the read.
 * @returns The fields to keep, none when there is no evidence.
 */
export async function firstShown(
  ports: Pick<CardPorts, 'evidence' | 'tree'>,
  state: z.infer<typeof Reviewed> & { readonly head: string },
  signal: AbortSignal,
): Promise<{ pictured?: string; shown?: string; seen?: Record<string, string> }> {
  const { head } = state;
  if (ports.evidence.size === 0 || state.evidence === undefined) return {};
  const tree = await ports.tree(state.slot, signal);
  const seen = tree.ok ? seenOf(tree.value, state.slot.base) : undefined;
  return { pictured: head, shown: head, ...(seen === undefined ? {} : { seen }) };
}

/**
 * Collects the evidence again once a CI repair, a catch-up or a push a revision or a review handed over changed what the pull request holds, before the verifier's second look and before its body is written, by the run that holds the branch: what the body shows is the newest head's. When the pushes since changed no path a provider draws with, the pictures stay and the head is marked as showing them. The files of an earlier time keep their public names, since the body shows them until then.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state; one whose evidence shows its head is left as it is.
 * @param signal Stops the providers.
 * @param seconds How long the providers may take together, which bounds how long each may take to tell whether it draws with the paths pushed too.
 * @returns The state with each provider's new entry, or the state as it was; a change that cannot be read leaves each provider's code, never an older image.
 */
export async function retaken(
  ports: Pick<CardPorts, 'evidence' | 'keep' | 'missed' | 'sandbox' | 'tree'>,
  context: StepContext,
  state: z.infer<typeof Drafted>,
  signal: AbortSignal,
  seconds: number = collectSeconds,
): Promise<Result<z.infer<typeof Drafted>, CallFailure>> {
  const { head } = state;
  if (ports.evidence.size === 0 || !stale(state)) return ok(state);
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return ok({ ...state, evidence: unread(ports, context, tree.error), shown: head });
  const seen = seenOf(tree.value, state.slot.base);
  const { seen: _before, ...rest } = state;
  const kept = seen === undefined ? rest : { ...rest, seen };
  const pushed =
    state.seen === undefined || seen === undefined ? undefined : touched(state.seen, seen);
  const change = { checkout: state.slot.path, paths: pushed ?? [] };
  const telling = Math.min(drawsMilliseconds, seconds * 1000);
  if (pushed !== undefined && !(await drawnWith(ports, change, telling)))
    return ok({ ...kept, shown: head });
  const asked = { state, changedPaths: tree.value.changed, take: head };
  const evidence = await askedAll(ports, context, asked, signal, seconds);
  return ok({ ...kept, evidence, shown: head });
}

/**
 * Asks every provider again what the checkout shows at a head pushed after the first collection, with the paths the checkout then changes; a checkout that cannot be read leaves each provider's code, never an older image.
 * @param ports The ports.
 * @param context The step's context.
 * @param at The state whose checkout holds the head, and the head.
 * @param signal Stops the providers.
 * @param seconds How long the providers may take together.
 * @returns Each provider's entry, which names the head.
 */
export async function takenAgain(
  ports: Pick<CardPorts, 'evidence' | 'keep' | 'missed' | 'sandbox' | 'tree'>,
  context: StepContext,
  { state, head }: { readonly state: Shown['state']; readonly head: string },
  signal: AbortSignal,
  seconds: number,
): Promise<EvidenceEntry[]> {
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return unread(ports, context, tree.error);
  const asked = { state, changedPaths: tree.value.changed, take: head };
  return askedAll(ports, context, asked, signal, seconds);
}
