import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import type { CardPorts } from '../shared/ports';
import {
  openLimit,
  type HoldReason,
  type Holder,
  type OpenChange,
  type OtherCard,
  type Planned,
} from '../shared/state';
import { namesCard } from '../verdicts/triage';
import { heldOf, overlapBudget, overlapCheckSeconds, released, runHolder } from './claim';
import { names, staleDays } from './landed';
import { listed, listerOf, ownLimit } from './open';

/** Where the check after the plan sends the run: on to its checkout, or to the wait. */
type PlanNext = Jump<'slot' | 'plan-overlap-wait', z.infer<typeof Planned>>;

/**
 * The package names the run's cards fix, from their fix targets written as repository|ecosystem|package, lowercased, each once.
 * @param state The planned state.
 * @returns The names.
 */
function packagesOf(state: z.infer<typeof Planned>): readonly string[] {
  const { item, riders } = state.input;
  const targets = [item, ...riders].flatMap((card) => card.targets ?? []);
  const named = targets.map((target) => target.split('|').at(-1)?.trim().toLowerCase() ?? '');
  return [...new Set(named)].filter((name) => name !== '');
}

/**
 * Why an earlier open run's plan overlaps the run's: it changes a path the run's plan changes, or its cards fix a target the run's cards fix.
 * @param state The planned state.
 * @param other The earlier run's card.
 * @returns Why, or undefined when they do not overlap.
 */
function overlapOf(state: z.infer<typeof Planned>, other: OtherCard): HoldReason | undefined {
  const { item, riders } = state.input;
  const targets = new Set([item, ...riders].flatMap((card) => card.targets ?? []));
  const paths = new Set(state.plan.paths);
  if ((other.paths ?? []).some((path) => paths.has(path))) return 'paths';
  if ((other.targets ?? []).some((target) => targets.has(target))) return 'targets';
  return undefined;
}

/**
 * Why the plan waits for an earlier open run that has no pull request yet: it is the run triage waited for, named exactly in its own "run", or its plan changes a path this plan changes, or its cards fix a target this card fixes.
 * @param state The planned state.
 * @param other The earlier run's card.
 * @returns Why, or undefined when the run does not wait for it.
 */
function holdOf(state: z.infer<typeof Planned>, other: OtherCard): HoldReason | undefined {
  if (other.pull !== undefined) return undefined;
  if (state.namedRun !== undefined && namesCard(other, state.namedRun)) return 'named';
  return overlapOf(state, other);
}

/**
 * Whether the plan waits for an earlier open run, as `holdOf` says.
 * @param state The planned state.
 * @param other The earlier run's card.
 * @returns True when the run waits for it.
 */
function holds(state: z.infer<typeof Planned>, other: OtherCard): boolean {
  return holdOf(state, other) !== undefined;
}

/**
 * Whether an open pull request of the run's own repository into its default branch, not from a fork and not a live run's, which the rules for earlier runs weigh, may make the planned change: it changes a path of the plan and names a package the card fixes in its title, description or files, or Edgar opened it, for a run that ended, and it changes every path of the plan. Any other, such as a bot's bump or a person's work on the same file, is left to the check of the change's lines before review.
 * @param state The planned state.
 * @param live The links of the pull requests of the open runs.
 * @param pull The open pull request as triage read it, or as read again.
 * @returns True when the run waits for it.
 */
function mayMake(
  state: z.infer<typeof Planned>,
  live: ReadonlySet<string>,
  pull: OpenChange,
): boolean {
  const { repository, defaultBranch } = state.project;
  if (pull.repository !== repository || pull.base !== defaultBranch || pull.fork) return false;
  if (live.has(pull.url)) return false;
  const theirs = new Set(pull.paths);
  if (pull.byEdgar && state.plan.paths.every((path) => theirs.has(path))) return true;
  if (!state.plan.paths.some((path) => theirs.has(path))) return false;
  const named = { title: `${pull.title}\n${pull.body}`, paths: pull.paths };
  return packagesOf(state).some((name) => names(named, name));
}

/**
 * The open pull requests of the run's repository the run waits for before its checkout, as `mayMake` says, leaving out, with a note on the run's log, one not updated in `staleDays`.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state.
 * @param others The open runs.
 * @returns The pull requests.
 */
function pendingPulls(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
  others: readonly OtherCard[],
): readonly OpenChange[] {
  const live = new Set(
    others.flatMap((other) => (other.pull === undefined ? [] : [other.pull.url])),
  );
  const since = ports.now().getTime() - staleDays * 24 * 3600 * 1000;
  const making = state.open.filter((pull) => mayMake(state, live, pull));
  for (const pull of making.filter((each) => Date.parse(each.updatedAt) < since)) {
    const days = String(staleDays);
    ports.unchecked(context, problem(errors, 'error_open_stale', { title: pull.title, days }));
  }
  return making.filter((pull) => Date.parse(pull.updatedAt) >= since);
}

/**
 * Before the checkout, so no implementer works in parallel on a change already under way, compares the plan with the earlier open card runs of the project and of any other project on the same repository, read afresh in the step's own transaction, and with the open pull requests of its repository as last read; it never ends a run as covered, since only the checks of the change's lines before review and at the claim do. An earlier run that holds it, as `holdOf` says, the run triage waited for among them, and any open pull request that may make the change, as `mayMake` says, make the run wait silently, its deadline clock stopped, and check again every 30 minutes, the pull requests read afresh, until none is left, within the 3 days every overlap wait of the run shares, as `overlapBudget` counts them, then go on. The wait records each run and pull request that holds it, why, and when it checks again, for the run page. An overlapping run that opened its pull request holds nothing, since the check before the first review round compares its lines with it. A replay is never held.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state, with the open pull requests read afresh after a wait.
 * @returns The jump on to the checkout or to the wait.
 */
export async function planOverlap(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Planned>,
): Promise<Result<PlanNext, CallFailure>> {
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return ok(new Jump('slot', state));
  const others = await ports.others(context);
  const holders = [
    ...others.flatMap((other) => {
      const why = holdOf(state, other);
      return why === undefined ? [] : [runHolder(other, why)];
    }),
    ...pendingPulls(ports, context, state, others).map((pull): Holder => ({
      title: pull.title,
      link: pull.url,
      why: 'change',
    })),
  ];
  if (holders.length === 0 && state.overlapFrom !== undefined)
    released(
      ports,
      context,
      state.others.filter((other) => holds(state, other)),
    );
  const { overlapWaited: _waited, overlapFrom: _from, ...rest } = state;
  const budget = overlapBudget(ports, state, holders.length > 0);
  const kept = { ...rest, ...budget.kept };
  if (!budget.waits) return ok(new Jump('slot', kept));
  const holding = heldOf(ports, overlapCheckSeconds, holders);
  return ok(new Jump('plan-overlap-wait', { ...kept, holding }));
}

/**
 * After a wait before the checkout, reads afresh the open pull requests of the run's own repository, as triage read them, and keeps them in place of those triage read there, so `plan-overlap` sees one merged or closed since; a run that never waited reads nothing, and a failure keeps the list as it was, noted on the run's log.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state.
 * @param signal Stops the calls.
 * @returns The state with the open pull requests read afresh.
 */
export async function planOpen(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Planned>, CallFailure>> {
  if (state.overlapFrom === undefined) return ok(state);
  const lister = await listerOf(ports, context, state, signal);
  if (!lister.ok || lister.value === undefined) return lister.ok ? ok(state) : lister;
  const { repository } = state.project;
  const read = await listed(ports, context, lister.value, repository, 'all');
  if (read === undefined) return ok(state);
  const others = state.open.filter((pull) => pull.repository !== repository);
  const fresh = [...read.pulls.slice(0, ownLimit), ...others];
  return ok({ ...state, open: fresh.slice(0, openLimit) });
}
