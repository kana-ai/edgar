import {
  inBackground,
  ok,
  problem,
  runBranchPrefix,
  type CallFailure,
  type Forge,
  type OpenPull,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import type { CardPorts } from '../shared/ports';
import { openLimit, type OpenChange, type Seen } from '../shared/state';
import { unread } from './landed';

/** The most repositories of the workspace's other projects one read lists the pull requests of. */
const repositoryLimit = 20;

/** The most repositories one read lists at once. */
const parallelLimit = 3;

/** The most open pull requests of the run's own repository triage reads; the rest of `openLimit` goes to the other repositories. */
export const ownLimit = openLimit / 2;

/** How much of a pull request's description triage reads, in characters. */
const bodyLimit = 300;

/**
 * Keeps what triage reads of an open pull request: Edgar opened it only when its branch carries a run's prefix in the same repository, and a fork's description is left out, so a fork can never speak as Edgar.
 * @param repository The repository it goes into.
 * @param pull The pull request as the forge lists it.
 * @returns The kept pull request.
 */
function openOf(repository: string, pull: OpenPull): OpenChange {
  return {
    repository,
    base: pull.base.slice(0, 1000),
    title: pull.title.slice(0, 1000),
    url: pull.url,
    fork: pull.fork,
    byEdgar: !pull.fork && pull.head.startsWith(runBranchPrefix),
    updatedAt: pull.updatedAt.toISOString(),
    body: pull.fork ? '' : pull.body.slice(0, bodyLimit),
    paths: pull.paths.slice(0, 20),
  };
}

/** What one read lists from: the forge's list of open pull requests, the links of the pull requests the card's own runs opened, and the signal of its background reads. */
export interface Lister {
  readonly listPulls: NonNullable<Forge['openPulls']>;
  readonly family: ReadonlySet<string>;
  readonly signal: AbortSignal;
}

/**
 * Builds what a read lists from: none for a project whose forge cannot list open pull requests, or for a replay, which reads none.
 * @param ports The ports.
 * @param context The step's context.
 * @param state Any state with the run's project.
 * @param signal Stops the calls.
 * @returns What the read lists from, none, or the failure to read the run's records.
 */
export async function listerOf(
  ports: CardPorts,
  context: StepContext,
  state: Pick<z.infer<typeof Seen>, 'project'>,
  signal: AbortSignal,
): Promise<Result<Lister | undefined, CallFailure>> {
  const forge = ports.forges.get(state.project.mount);
  if (forge?.openPulls === undefined) return ok(undefined);
  const replay = await ports.replay(context);
  if (!replay.ok || replay.value) return replay.ok ? ok(undefined) : replay;
  const family = await ports.family(context);
  if (!family.ok) return family;
  const background = inBackground(signal);
  return ok({
    listPulls: forge.openPulls,
    family: new Set(family.value.map((pull) => pull.url)),
    signal: background,
  });
}

/** One repository's kept open pull requests, and whether the forge marks that repository private. */
interface Listed {
  readonly pulls: OpenChange[];
  readonly private: boolean;
}

/** Which open pull requests of a repository a read keeps: all of them, for the run's own repository, or only those Edgar opened, for another, and then none when that one is private and the run's is public. */
type Kept = 'all' | { readonly publicOnly: boolean };

/**
 * Lists one repository's open pull requests, none of the card's own runs, as `Kept` says; a list the forge cut is noted on the run's log, and a failure to list them is noted and lists none.
 * @param ports The ports.
 * @param context The step's context.
 * @param lister What the read lists from.
 * @param repository The repository.
 * @param kept Which of them to keep.
 * @returns The kept pull requests, oldest first, with the repository's privacy, or undefined when the forge could not list them.
 */
export async function listed(
  ports: CardPorts,
  context: StepContext,
  lister: Lister,
  repository: RepositoryName,
  kept: Kept,
): Promise<Listed | undefined> {
  const read = await lister.listPulls(repository, lister.signal);
  if (!read.ok) return unread(ports, context, undefined, read.error);
  const hidden = read.value.private;
  if (kept !== 'all' && kept.publicOnly && hidden) return { pulls: [], private: hidden };
  if (!read.value.complete) {
    const what = `past ${repository}'s page limit`;
    ports.unchecked(context, problem(errors, 'error_open_unread', { what }));
  }
  const pulls = read.value.pulls
    .filter((pull) => !lister.family.has(pull.url))
    .map((pull) => openOf(repository, pull))
    .filter((pull) => kept === 'all' || pull.byEdgar);
  return { pulls, private: hidden };
}

/**
 * The repositories of the workspace's other projects, each once, without the run's own, at most `repositoryLimit`, noting on the run's log the ones left out.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The seen state.
 * @returns The repositories.
 */
function othersOf(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Seen>,
): readonly RepositoryName[] {
  const { repository, neighbours } = state.project;
  const all = neighbours.flatMap((other) => other.repositories ?? [other.repository]);
  const unique = [...new Set(all)].filter((name) => name !== repository);
  if (unique.length > repositoryLimit) {
    const what = `${unique.length - repositoryLimit} repositories of other projects`;
    ports.unchecked(context, problem(errors, 'error_open_unread', { what }));
  }
  return unique.slice(0, repositoryLimit);
}

/**
 * Lists the pull requests Edgar opened in the repositories of the workspace's other projects, at most `parallelLimit` repositories at once, in their order, none of a private one unless the run's own repository is private on both the project's word and the forge's, so text from a private repository never reaches one that may be public.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The seen state.
 * @param lister What the read lists from.
 * @param hidden Whether the forge marked the run's own repository private, undefined when its list could not be read.
 * @returns The pull requests, repository by repository, each oldest first.
 */
async function elsewhere(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Seen>,
  lister: Lister,
  hidden: boolean | undefined,
): Promise<OpenChange[]> {
  const repositories = othersOf(ports, context, state);
  const kept = { publicOnly: !(state.project.private && hidden === true) };
  const found: OpenChange[] = [];
  for (let start = 0; start < repositories.length; start += parallelLimit) {
    const batch = repositories.slice(start, start + parallelLimit);
    const read = await Promise.all(
      batch.map(
        async (repository) => (await listed(ports, context, lister, repository, kept))?.pulls ?? [],
      ),
    );
    found.push(...read.flat());
  }
  return found;
}

/**
 * Keeps at most a number of pull requests, noting on the run's log how many were left out.
 * @param ports The ports.
 * @param context The step's context.
 * @param pulls The pull requests, oldest first.
 * @param limit The most kept.
 * @param where Where they were read, for the note.
 * @returns The kept pull requests.
 */
function capped(
  ports: CardPorts,
  context: StepContext,
  pulls: readonly OpenChange[],
  limit: number,
  where: string,
): OpenChange[] {
  if (pulls.length > limit) {
    const what = `${pulls.length - limit} of ${where}, past the ${limit} triage reads`;
    ports.unchecked(context, problem(errors, 'error_open_unread', { what }));
  }
  return pulls.slice(0, limit);
}

/**
 * Before triage, reads through the project's forge every open pull request of its repository, whoever opened it, each with the branch it goes into, and those Edgar opened, by the branch prefix of a run in the same repository, in the repositories of the workspace's other projects, none of a private one unless the run's repository is private on both the project's word and the forge's, none of the card's own runs, oldest first: at most 15 of the run's repository and the rest of 30 from the others, so triage and the planner see a change already under way anywhere in the workspace, even one whose run ended. A replay reads none. Each read is background work and may take the list the forge kept from the last minute; a forge that cannot list them, a rate limit or any failure lists none for that repository, and a list cut short is noted on the run's log; none fails the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The seen state.
 * @param signal Stops the calls.
 * @returns The state with the open pull requests.
 */
export async function openRead(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Seen>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Seen>, CallFailure>> {
  const lister = await listerOf(ports, context, state, signal);
  if (!lister.ok || lister.value === undefined) return lister.ok ? ok(state) : lister;
  const own = await listed(ports, context, lister.value, state.project.repository, 'all');
  const kept = capped(ports, context, own?.pulls ?? [], ownLimit, 'this repository');
  const others = await elsewhere(ports, context, state, lister.value, own?.private);
  const rest = capped(ports, context, others, openLimit - kept.length, 'the other repositories');
  return ok({ ...state, open: [...kept, ...rest] });
}
