import {
  err,
  ok,
  upstreamId,
  type CallFailure,
  type Forge,
  type ProviderError,
  type RepositoryName,
  type Result,
  type UpstreamId,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { FactRef } from '@edgar/agents';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { carried, Reply, replyJson } from '../shared/reply';
import { Triaged, type ProjectFacts, type RunInput, type Seen } from '../shared/state';
import type { MoveProof, ProposedClose } from '../verdicts/triage';
import { PlanDecline, PlanMove } from './plan';
import { forgeOf } from './push';

/** A planner's reply, with why the proof of the move it answered did not hold, absent when it held, could not be checked, was no move, or was stored before the check, and, for a decline that proposes a close, whether the close's proof held for every finding, absent when it did not or the reply was stored before the check, the findings whose places it quotes when it held for some, and why it did not hold; and, for a decline that cites commits, whether every one is on the default branch. */
export const PlanChecked = Reply.extend({
  disproved: z.string().min(1).max(300).optional(),
  proven: z.boolean().optional(),
  quoted: z.array(upstreamId).max(20).optional(),
  unproven: z.string().min(1).max(300).optional(),
  confirmed: z.boolean().optional(),
});

/** What a move's proof is checked against: the run's project, whose forge reads the file, and the projects the card can go to. */
export interface ProofFacts {
  readonly project: ProjectFacts;
  readonly movable: readonly string[];
}

/** The fewest characters besides white space a quote holds, so a few common letters never prove a file. */
const quoteMinimum = 12;

/** The most characters a reason a proof did not hold takes, so it fits the reply it is kept with. */
const reasonLimit = 280;

/**
 * Puts a path a model wrote in the form a forge reads: no leading slash or `./`, no doubled or trailing slash.
 * @param path The path as written.
 * @returns The path from the repository's root.
 */
function rootPath(path: string): string {
  return path
    .trim()
    .replace(/\/{2,}/g, '/')
    .replace(/^(?:\.?\/)+/, '')
    .replace(/\/+$/, '');
}

/**
 * Collapses every run of white space to one space, so a quote matches the file whatever its indentation or line breaks.
 * @param text The text.
 * @returns The text with single spaces, trimmed.
 */
function spaced(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Tells an outage from a refusal: only a failure that may pass, or a forge that is down or rate limited, leaves the proof unknown.
 * @param failure The forge's failure.
 * @returns True for an outage.
 */
function outage(failure: ProviderError): boolean {
  return (
    failure.retry === 'temporary' ||
    failure.kind === 'unavailable' ||
    failure.kind === 'rate_limited'
  );
}

/**
 * Lists every repository of a project the card can go to, first one first; a state stored before the full list was kept has only the first.
 * @param facts The run's project, with the workspace's other projects.
 * @param target The project the card moves to.
 * @returns The repositories, empty when the project is not listed.
 */
function repositoriesOf(facts: ProofFacts, target: string): readonly RepositoryName[] {
  const entry = facts.project.neighbours.find((neighbour) => neighbour.project === target);
  return entry === undefined ? [] : (entry.repositories ?? [entry.repository]);
}

/** What reading a proof's file found: the quoted line, an outage that left it unknown, a failure that may pass, or why it does not show the code. */
type QuoteRead = 'held' | 'out' | { readonly failure: ProviderError } | { readonly why: string };

/**
 * Reads the proof's file through the forge and says whether it holds the quoted line: held, out when the forge is down, or why not: missing, a folder, too large, refused, or without the line.
 * @param reader The forge's file reader.
 * @param repository The repository, as the workspace names it.
 * @param proof The proof.
 * @param signal Stops the forge call.
 * @returns What the read found.
 */
async function quoteRead(
  reader: NonNullable<Forge['fileText']>,
  repository: RepositoryName,
  proof: MoveProof,
  signal: AbortSignal,
): Promise<QuoteRead> {
  const path = rootPath(proof.path);
  if (path === '') return { why: 'The proof names no file.' };
  if (proof.quote.replace(/\s/g, '').length < quoteMinimum)
    return {
      why: `The quote is too short to prove anything: quote one whole, distinctive line of at least ${quoteMinimum} characters besides spaces.`,
    };
  const read = await reader(repository, path, signal);
  if (!read.ok && read.error.retry === 'temporary') return { failure: read.error };
  if (!read.ok)
    return outage(read.error) ? 'out' : { why: `Edgar could not read ${path} in ${repository}.` };
  if (read.value === undefined)
    return {
      why: `${path} is not a file of at most 1 MiB on the default branch of ${repository}.`,
    };
  if (spaced(read.value).includes(spaced(proof.quote))) return 'held';
  return { why: `${path} in ${repository} does not hold the quoted line.` };
}

/**
 * Checks the proof of a move, by triage or the planner: it must name a file in a repository of the project the card moves to, and a line that file holds on the default branch, read through the forge, so a project that lists no repository never takes a card. A move to a project the card cannot go to is left to the move itself; a forge that cannot read files, or is out, lets the move go, so an outage never holds a card.
 * shortcut: the target's repository is read through the run project's forge mount, since the project facts carry no mount for it; add the mount to the neighbours when a workspace mixes forges.
 * @param ports The ports, for the forge.
 * @param facts The run's project and the projects the card can go to.
 * @param target The project the move names.
 * @param proof The proof the move names.
 * @param signal Stops the forge call.
 * @returns Why the proof did not hold, or undefined when it held or could not be checked.
 */
export async function disproof(
  ports: Pick<CardPorts, 'forges'>,
  facts: ProofFacts,
  target: string | undefined,
  proof: MoveProof | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (target === undefined || !facts.movable.includes(target)) return undefined;
  if (proof === undefined)
    return `The move names no proof. Add "proof": {"repository", "path", "quote"}: a file in ${target}'s repository and one line of it that shows the code.`;
  const repositories = repositoriesOf(facts, target);
  if (repositories.length === 0)
    return `${target} lists no repository with an owner and a name, so no proof can show the code is there.`;
  const named = proof.repository.toLowerCase();
  const repository = repositories.find((entry) => entry.toLowerCase() === named);
  if (repository === undefined)
    return `The proof names ${proof.repository}, but ${target} works on ${repositories.join(', ')}.`.slice(
      0,
      reasonLimit,
    );
  const forge = forgeOf(ports, facts.project.mount);
  const reader = forge.ok ? forge.value.fileText : undefined;
  if (reader === undefined) return undefined;
  const read = await quoteRead(reader, repository, proof, signal);
  return typeof read === 'string' || 'failure' in read ? undefined : read.why.slice(0, reasonLimit);
}

/** Why Edgar takes no close of a finding with a fixed version. */
const fixedText =
  'A finding of this card has a fixed version: Edgar never closes it, so work the card and upgrade to the fixed release.';

/** Why Edgar takes no risk to tolerate of a finding its scanner says nothing of a fix for. */
const unknownFixText =
  'The scanner does not say whether a fixed version exists for every finding of this card: a risk to tolerate is closed only when no fix exists, so work the card.';

/**
 * Tells why a close cannot rest on its proof whatever it quotes: a finding the run carries has a fixed version, which the run fixes instead, or, for a risk to tolerate, one has no word on a fix.
 * @param input The run input, with the findings it carries.
 * @param close The close proposed.
 * @returns Why, or undefined when its proof decides.
 */
function closeRefusal(input: RunInput, close: ProposedClose): string | undefined {
  const items = [input.item, ...input.riders];
  if (items.some((item) => item.fixable === true)) return fixedText;
  if (close.reason === 'tolerable' && !items.every((item) => item.fixable === false))
    return unknownFixText;
  return undefined;
}

/** What checking a close found: the findings whose own places a proof line quotes, at least one, or why none is closed. */
export type CloseCheck = { readonly quoted: readonly UpstreamId[] } | { readonly why: string };

/** The file names package managers keep a project's dependencies in, its manifests and lockfiles. */
const manifests = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'requirements.txt',
  'pipfile',
  'pipfile.lock',
  'poetry.lock',
  'pyproject.toml',
  'uv.lock',
  'go.mod',
  'go.sum',
  'cargo.toml',
  'cargo.lock',
  'gemfile',
  'gemfile.lock',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'gradle.lockfile',
  'packages.lock.json',
]);

/**
 * Splits a path into its folder and its lower-case file name.
 * @param path The path from the repository's root.
 * @returns The folder, empty at the root, and the file name.
 */
function folderAndName(path: string): readonly [string, string] {
  const cut = path.lastIndexOf('/');
  return [cut < 0 ? '' : path.slice(0, cut), path.slice(cut + 1).toLowerCase()];
}

/**
 * Tells whether a proof line is in a place a finding names: the file itself, or, when that place is a manifest or lockfile, another manifest beside it, such as the package.json beside a yarn.lock, which says what the project depends on; a code finding's quote must be in the file it flags.
 * @param place The path the finding names.
 * @param path The proof line's path.
 * @returns True when the line is there.
 */
export function inPlace(place: string, path: string): boolean {
  const named = rootPath(place);
  if (path === named) return true;
  const [folder, name] = folderAndName(named);
  const [proofFolder, proofName] = folderAndName(path);
  return manifests.has(name) && manifests.has(proofName) && folder === proofFolder;
}

/**
 * Checks each proof line of a close against the forge: it is in the run's own repository, and its file holds its line on the default branch.
 * @param reader The forge's file reader.
 * @param project The run's project.
 * @param proof The proof lines, at least one.
 * @param signal Stops the forge calls.
 * @returns Why a line did not hold, undefined when all held, or a failure that may pass, so the step is tried again.
 */
async function linesHeld(
  reader: NonNullable<Forge['fileText']>,
  project: ProjectFacts,
  proof: readonly MoveProof[],
  signal: AbortSignal,
): Promise<Result<string | undefined, CallFailure>> {
  for (const line of proof) {
    if (line.repository.toLowerCase() !== project.repository.toLowerCase())
      return ok(
        `A proof line names ${line.repository}, not this project's repository ${project.repository}.`.slice(
          0,
          reasonLimit,
        ),
      );
    const read = await quoteRead(reader, project.repository, line, signal);
    if (typeof read !== 'string' && 'failure' in read) return err(read.failure);
    if (read === 'out')
      return ok('The forge could not be reached, so the proof lines could not be checked.');
    if (read !== 'held') return ok(read.why.slice(0, reasonLimit));
  }
  return ok(undefined);
}

/**
 * Checks the proof of a close, by triage or the planner: it names from 1 to `closeProofLimit` lines, each in the run's own repository, and the file of each holds its line on the default branch, read through the forge; a finding is closed only when its lines quote every place it names, since its scanner ignores all of them at once, so a batch closes only the findings its lines quote in full; no close is proven when a finding has a fixed version, and a risk to tolerate is not when one has no word on a fix. Unlike a move, a check that cannot be made fails the close: no proof, a forge that cannot read files, or a file it refuses, since closing a finding on a reading nothing proved could hide a real one; a forge failure that may pass is returned, so the step is tried again instead.
 * @param ports The ports, for the forge.
 * @param state The run's project and input.
 * @param close The close proposed.
 * @param signal Stops the forge calls.
 * @returns The findings the close covers, why it covers none, or a failure that may pass.
 */
export async function closeChecked(
  ports: Pick<CardPorts, 'forges'>,
  state: { readonly project: ProjectFacts; readonly input: RunInput },
  close: ProposedClose,
  signal: AbortSignal,
): Promise<Result<CloseCheck, CallFailure>> {
  const refusal = closeRefusal(state.input, close);
  if (refusal !== undefined) return ok({ why: refusal });
  if (close.proof.length === 0)
    return ok({ why: 'The close names no proof lines: quote the lines of code you checked.' });
  const forge = forgeOf(ports, state.project.mount);
  const reader = forge.ok ? forge.value.fileText : undefined;
  if (reader === undefined)
    return ok({ why: "This project's forge cannot read files, so no proof can be checked." });
  const held = await linesHeld(reader, state.project, close.proof, signal);
  if (!held.ok) return held;
  if (held.value !== undefined) return ok({ why: held.value });
  const paths = close.proof.map((line) => rootPath(line.path));
  const quoted = [state.input.item, ...state.input.riders].flatMap((item) =>
    (item.places ?? []).length > 0 &&
    (item.places ?? []).every((place) => paths.some((path) => inPlace(place, path)))
      ? [item.upstreamId]
      : [],
  );
  if (quoted.length > 0) return ok({ quoted });
  const places = [state.input.item, ...state.input.riders].flatMap((item) => item.places ?? []);
  return ok({
    why: (places.length === 0
      ? 'The finding names no file Edgar can check a close against, so Edgar does not close it.'
      : `The proof lines do not quote every place a finding names: quote code in each of ${places.slice(0, 5).join(', ')}.`
    ).slice(0, reasonLimit),
  });
}

/**
 * Puts what a close check found in the fields a checked reply keeps: proven for every finding, the findings it covers for some, or why it covers none.
 * @param input The run input.
 * @param checked What the check found.
 * @returns The fields.
 */
export function closeFields(
  input: RunInput,
  checked: CloseCheck,
): { readonly proven?: true; readonly quoted?: UpstreamId[]; readonly unproven?: string } {
  if ('why' in checked) return { unproven: checked.why.slice(0, 300) };
  return coversAll(input, checked.quoted) ? { proven: true } : { quoted: [...checked.quoted] };
}

/**
 * Tells whether a close covers every finding the run carries.
 * @param input The run input.
 * @param quoted The findings the close covers.
 * @returns True when it covers them all.
 */
function coversAll(input: RunInput, quoted: readonly string[]): boolean {
  return [input.item, ...input.riders].every((item) => quoted.includes(item.upstreamId));
}

/**
 * Checks the proof of a move the planner answered before the reply is read, as triage's moves are checked, and the proof of a close a decline proposes, as triage's closes are checked, a close whose cited commit is not on the default branch refused as triage's is; any other reply passes as it is.
 * shortcut: the projects the card can go to are those the plan's state was stored with, so a state stored before they were read checks none; read them again here when that matters.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The planner's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with why its move's proof did not hold or what its close's proof covers, or the failure to read the stored state or a forge failure that may pass.
 */
export async function checkedPlan(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof PlanChecked>, CallFailure>> {
  const json = replyJson(reply.text);
  const value = json.ok ? json.value : undefined;
  const moving = PlanMove.safeParse(value);
  const declining = PlanDecline.safeParse(value);
  const close = declining.success ? declining.data.close : undefined;
  const cites = declining.success && (declining.data.facts ?? []).length > 0;
  if (!moving.success && close === undefined && !cites) return ok(reply);
  const stored = await carried(ports, context, 'plan', Triaged);
  if (!stored.ok) return stored;
  if (moving.success) {
    const { project, proof } = moving.data.move;
    const why = await disproof(ports, stored.value, project, proof, signal);
    return ok(why === undefined ? reply : { ...reply, disproved: why });
  }
  const commits = declining.success ? commitsOf(declining.data.facts ?? []) : [];
  const failed = await unconfirmedCommits(ports, context, stored.value, commits, signal);
  if (!failed.ok) return failed;
  const confirmed = commits.length > 0 && failed.value.length === 0 ? { confirmed: true } : {};
  if (close === undefined) return ok({ ...reply, ...confirmed });
  if (failed.value.length > 0) {
    const why = `A commit it cites could not be confirmed: ${failed.value.join('; ')}`;
    return ok({ ...reply, unproven: why.slice(0, 300) });
  }
  const checked = await closeChecked(ports, stored.value, close, signal);
  if (!checked.ok) return checked;
  return ok({ ...reply, ...confirmed, ...closeFields(stored.value.input, checked.value) });
}

/**
 * Picks the commits among the facts a reply cites.
 * @param facts The facts, a fact that could not be read left out.
 * @returns The commits.
 */
function commitsOf(
  facts: readonly (FactRef | undefined)[],
): readonly Extract<FactRef, { kind: 'commit' }>[] {
  return facts.flatMap((fact) => (fact?.kind === 'commit' ? [fact] : []));
}

/**
 * Reads the commit a decline's commits must be on: for a replay, the base it was pinned to, so it judges the tree its run read; otherwise the default branch's head now.
 * @param ports The ports.
 * @param context The step's context.
 * @param seen The run's state at triage.
 * @param signal Stops the forge call.
 * @returns The commit, undefined when the head could not be read, or a temporary failure.
 */
async function tipOf(
  ports: CardPorts,
  context: StepContext,
  seen: z.infer<typeof Seen>,
  signal: AbortSignal,
): Promise<Result<string | undefined, CallFailure>> {
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value && seen.input.base !== null) return ok(seen.input.base);
  const forge = forgeOf(ports, seen.project.mount);
  if (!forge.ok) return forge;
  const { repository, defaultBranch } = seen.project;
  const head = await forge.value.head(repository, defaultBranch, signal);
  if (!head.ok && head.error.retry === 'temporary') return head;
  return ok(head.ok ? head.value : undefined);
}

/**
 * Lists each commit a decline or a close cites that Edgar could not confirm: it must be in the project's repository and on its default branch, read through the forge, or for a replay on the base it was pinned to. A temporary forge failure is returned, so the step is tried again.
 * @param ports The ports.
 * @param context The step's context.
 * @param seen The run's state at triage.
 * @param commits The commits cited.
 * @param signal Stops the forge calls.
 * @returns Why each commit that could not be confirmed was not, or a temporary failure.
 */
export async function unconfirmedCommits(
  ports: CardPorts,
  context: StepContext,
  seen: z.infer<typeof Seen>,
  commits: readonly Extract<FactRef, { kind: 'commit' }>[],
  signal: AbortSignal,
): Promise<Result<readonly string[], CallFailure>> {
  if (commits.length === 0) return ok([]);
  const { project } = seen;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const tip = await tipOf(ports, context, seen, signal);
  if (!tip.ok) return tip;
  const failed: string[] = [];
  for (const fact of commits) {
    const short = fact.sha.slice(0, 12);
    const compare = forge.value.contains;
    if (fact.repository.toLowerCase() !== project.repository.toLowerCase()) {
      failed.push(`${short} is in ${fact.repository}, not in ${project.repository}`);
      continue;
    }
    if (tip.value === undefined || compare === undefined) {
      failed.push(`${short} could not be compared with ${project.defaultBranch}`);
      continue;
    }
    const held = await compare(project.repository, fact.sha, tip.value, signal);
    if (!held.ok && held.error.retry === 'temporary') return held;
    if (!held.ok) failed.push(`${short} could not be found in ${project.repository}`);
    else if (!held.value) failed.push(`${short} is not on ${project.defaultBranch}`);
  }
  return ok(failed);
}

/**
 * Tells whether the run's card is a scanner finding, which a "nothing" may end only with a commit Edgar confirmed.
 * @param seen The seen state.
 * @returns True for a card that holds findings.
 */
export function isFinding(seen: z.infer<typeof Seen>): boolean {
  return (seen.input.item.findings ?? []).length > 0;
}
