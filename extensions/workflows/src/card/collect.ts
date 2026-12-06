import {
  describeThrown,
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
import { errors } from '../error';
import type { CardPorts } from '../shared/ports';
import type { EvidenceEntry, Drafted, Reviewed } from '../shared/state';
import { collectSeconds } from './catalog';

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
 * @returns Its answer.
 */
async function answerOf(
  mount: string,
  provider: EvidenceProvider,
  request: Omit<EvidenceRequest, 'sandbox'>,
  milliseconds: number,
  open: (signal: AbortSignal) => Sandbox & AsyncDisposable,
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
  return await keyedCall(`evidence:${request.runId}:${mount}`, ended, call, {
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
    const answer = await answerOf(mount, provider, asked, Math.floor(share), (ended) =>
      ports.sandbox(state.slot, changedPaths, ended),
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
 * @returns The state with each provider's entry, or the state as it was when no provider is mounted or the evidence is there.
 */
export async function collected<State extends z.infer<typeof Reviewed>>(
  ports: Pick<CardPorts, 'evidence' | 'keep' | 'missed' | 'sandbox'>,
  context: StepContext,
  state: State,
  signal: AbortSignal,
  seconds: number = collectSeconds,
): Promise<Result<State, CallFailure>> {
  if (ports.evidence.size === 0 || state.evidence !== undefined) return ok(state);
  const changedPaths = state.rounds.at(-1)?.changedPaths ?? state.plan.paths;
  const evidence = await askedAll(ports, context, { state, changedPaths }, signal, seconds);
  return ok({ ...state, evidence });
}

/**
 * Tells the host that no provider could be asked again, since the change could not be read.
 * @param ports The ports.
 * @param context The step's context.
 * @param failure Why it could not be read.
 * @returns An entry with the code for each provider.
 */
function unread(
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
 * Collects the evidence again once a CI repair, a catch-up or a push a revision or a review handed over changed what the pull request holds, before the verifier's second look and before its body is written, by the run that holds the branch: what the body shows is the newest head's. The files of an earlier time keep their public names, since the body shows them until then.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state; one whose evidence shows its head is left as it is.
 * @param signal Stops the providers.
 * @param seconds How long the providers may take together.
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
  const untouched = state.repairs === 0 && state.catchUp.count === 0 && state.handed === undefined;
  if (ports.evidence.size === 0 || untouched || state.shown === head) return ok(state);
  const evidence = await takenAgain(ports, context, { state, head }, signal, seconds);
  return ok({ ...state, evidence, shown: head });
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
