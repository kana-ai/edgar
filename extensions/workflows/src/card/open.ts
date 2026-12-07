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

/** The most open pull requests of the run's own repository triage reads; the rest of `openLimit` goes to the other repositories. */
const ownLimit = openLimit / 2;

/** How much of a pull request's description triage reads, in characters. */
const bodyLimit = 300;

/**
 * Keeps what triage reads of an open pull request.
 * @param repository The repository it goes into.
 * @param pull The pull request as the forge lists it.
 * @returns The kept pull request.
 */
function openOf(repository: string, pull: OpenPull): OpenChange {
  return {
    repository,
    title: pull.title.slice(0, 1000),
    url: pull.url,
    byEdgar: pull.head.startsWith(runBranchPrefix),
    body: pull.body.slice(0, bodyLimit),
    paths: pull.paths.slice(0, 20),
  };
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

/** What one read lists from: the forge's list of open pull requests, the links of the pull requests the card's own runs opened, and the signal of its background reads. */
interface Lister {
  readonly listPulls: NonNullable<Forge['openPulls']>;
  readonly family: ReadonlySet<string>;
  readonly signal: AbortSignal;
}

/**
 * Lists one repository's open pull requests, none of the card's own runs, and only those Edgar opened unless asked for all; a failure to list them, or a list the forge cut, is noted on the run's log, and a failure lists none.
 * @param ports The ports.
 * @param context The step's context.
 * @param lister What the read lists from.
 * @param repository The repository.
 * @param all Whether to keep pull requests a person opened too.
 * @returns The kept pull requests, oldest first.
 */
async function listed(
  ports: CardPorts,
  context: StepContext,
  lister: Lister,
  repository: RepositoryName,
  all: boolean,
): Promise<OpenChange[]> {
  const read = await lister.listPulls(repository, lister.signal);
  if (!read.ok) return unread(ports, context, [], read.error);
  if (!read.value.complete)
    ports.unchecked(
      context,
      problem(errors, 'error_open_unread', { what: `past ${repository}'s page limit` }),
    );
  return read.value.pulls
    .filter((pull) => !lister.family.has(pull.url))
    .map((pull) => openOf(repository, pull))
    .filter((pull) => all || pull.byEdgar);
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
 * Before triage, reads through the project's forge every open pull request of its repository, whoever opened it, and those Edgar opened, by the branch prefix of a run, in the repositories of the workspace's other projects, none of the card's own runs, oldest first: at most 15 of the run's repository and the rest of 30 from the others, so triage and the planner see a change already under way anywhere in the workspace, even one whose run ended. A replay reads none. Each read is background work and may take the list the forge kept from the last minute; a forge that cannot list them, a rate limit or any failure lists none for that repository, and a list cut short is noted on the run's log; none fails the run.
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
  const forge = ports.forges.get(state.project.mount);
  if (forge?.openPulls === undefined) return ok(state);
  const replay = await ports.replay(context);
  if (!replay.ok || replay.value) return replay.ok ? ok(state) : replay;
  const family = await ports.family(context);
  if (!family.ok) return family;
  const lister = {
    listPulls: forge.openPulls,
    family: new Set(family.value),
    signal: inBackground(signal),
  };
  const own = await listed(ports, context, lister, state.project.repository, true);
  const kept = capped(ports, context, own, ownLimit, 'this repository');
  const others: OpenChange[] = [];
  for (const repository of othersOf(ports, context, state))
    others.push(...(await listed(ports, context, lister, repository, false)));
  const rest = capped(ports, context, others, openLimit - kept.length, 'the other repositories');
  return ok({ ...state, open: [...kept, ...rest] });
}
