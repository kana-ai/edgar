import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { coveredText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import type { Halt, OtherCard, Planned } from '../shared/state';
import { overlapWaitSeconds } from './claim';
import { halted } from './tracker';

/** Where the check after the plan sends the run: on to its checkout, the wait for an earlier run, or the end as covered. */
type PlanNext =
  | Jump<'slot' | 'plan-overlap-wait', z.infer<typeof Planned>>
  | Jump<'ended', z.infer<typeof Halt>>;

/**
 * The fix targets the run's cards name, each once.
 * @param state The planned state.
 * @returns The targets.
 */
function targetsOf(state: z.infer<typeof Planned>): ReadonlySet<string> {
  const { item, riders } = state.input;
  return new Set([item, ...riders].flatMap((card) => card.targets ?? []));
}

/**
 * Whether an earlier open run's plan changes a path the run's plan changes, or its cards fix a target the run's cards fix.
 * @param state The planned state.
 * @param other The earlier run's card.
 * @returns True when they overlap.
 */
function overlaps(state: z.infer<typeof Planned>, other: OtherCard): boolean {
  const targets = targetsOf(state);
  const paths = new Set(state.plan.paths);
  return (
    (other.paths ?? []).some((path) => paths.has(path)) ||
    (other.targets ?? []).some((target) => targets.has(target))
  );
}

/**
 * Whether triage named the earlier run's card as the one that covers this card, by its link, key or title in its reason, and the plan changes no path outside that run's plan.
 * @param state The planned state.
 * @param other The earlier run's card.
 * @returns True when the earlier run already covers the plan.
 */
function covers(state: z.infer<typeof Planned>, other: OtherCard): boolean {
  const reason = state.reason.toLowerCase();
  const names = [other.url, other.key, other.title].filter((name) => name !== undefined);
  const named = names.some((name) => reason.includes(name.toLowerCase()));
  const theirs = new Set(other.paths ?? []);
  return named && theirs.size > 0 && state.plan.paths.every((path) => theirs.has(path));
}

/**
 * Before the checkout, so no implementer works in parallel on a change already under way, compares the plan with the earlier open card runs of the project and of any other project on the same repository, read afresh in the step's own transaction: one triage named as covering this card whose plan holds every path of this one ends the run as covered, naming it; one whose plan changes a path this plan changes, or whose cards fix a target this card fixes, and that has no pull request yet makes the run wait silently, its deadline clock stopped, and check again every 30 minutes, until that run opens its pull request or ends, for at most 3 days, then go on. A run whose overlapping runs all opened their pull requests goes on, since the check before the first review round compares its lines with theirs. A replay is never held.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state.
 * @returns The jump on to the checkout, to the wait, or to the end as covered.
 */
export async function planOverlap(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Planned>,
): Promise<Result<PlanNext, CallFailure>> {
  const { overlapSince, ...rest } = state;
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return ok(new Jump('slot', rest));
  const overlapping = (await ports.others(context)).filter((other) => overlaps(state, other));
  const covering = overlapping.find((other) => covers(state, other));
  if (covering !== undefined) {
    const { pull, ...named } = covering;
    const found = problem(errors, 'error_change_covered', {
      title: covering.title,
      pull: pull?.url ?? 'no pull request yet',
    });
    const text = coveredText({ ...named, ...(pull === undefined ? {} : { pull: pull.url }) });
    return ok(await halted(ports, context, state, text, found));
  }
  const since = overlapSince ?? ports.now().toISOString();
  const waits = ports.now().getTime() - Date.parse(since) < overlapWaitSeconds * 1000;
  if (!overlapping.some((other) => other.pull === undefined) || !waits)
    return ok(new Jump('slot', rest));
  return ok(new Jump('plan-overlap-wait', { ...rest, overlapSince: since }));
}
