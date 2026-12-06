import {
  declinedRun,
  OpenQuestion,
  WebLink,
  type OutputOf,
  type RunListItem,
  type RunOutcome,
} from '@edgar/contracts';
import type { JsonValue } from '@edgar/database';
import { deploySignal, namedCard, namingOf, pullSignal } from '@edgar/engine';
import { z } from 'zod';
import {
  cents,
  currentStep,
  failureCodeOf,
  failureText,
  secondsBetween,
  sourcePattern,
  stoppedStep,
} from './format';
import type { RunFacts, StepBrief } from './record';

/** The part of a run's input that holds its ticket's page, as a feeder stored it. */
const StoredItem = z.object({ item: z.object({ url: WebLink }) });

/** The part of a run's input that holds its card's short key, such as ENG-412, when the feeder gave one. */
const StoredKey = z.object({ item: z.object({ key: z.string().min(1) }) });

/** The part of a draft step's output that holds the pull request it opened, or of a last step's output that holds the pull request a card's run asked to review. */
const StoredPull = z.union([
  z.object({ pull: z.object({ url: WebLink }) }).transform((stored) => stored.pull.url),
  z.object({ handed: z.object({ link: WebLink }) }).transform((stored) => stored.handed.link),
]);

/** The part of a run's input that names the person whose request its card is. */
const StoredBehalf = z.object({
  item: z.object({ requestedBy: z.object({ name: z.string().trim().min(1) }) }),
});

/** The part of a run's input that names the person its card belongs to. */
const StoredOwner = z.object({
  item: z.object({
    owner: z.object({ name: z.string().trim().min(1), role: z.enum(['assignee', 'creator']) }),
  }),
});

/**
 * Names and links a run's ticket as `namedCard` does for text kept inside: by the card Edgar filed on a tracker for the run's machine-written item, when it filed one; otherwise by a person's card's short key and the page the feeder stored for it, so a machine finding's own key and page are never shown and it is named by its title. A run that kept neither, such as a retry or a revision, takes them from its card. Only an https address is a link.
 * @param facts The run and its card.
 * @returns The key and the link, each when there is one.
 */
function ticketOf(facts: RunFacts): {
  readonly key: string | undefined;
  readonly url: string | undefined;
} {
  const { run } = facts;
  const item = StoredItem.safeParse(run.input).data?.item;
  const own = StoredKey.safeParse(run.input).data?.item.key;
  const naming = namingOf(run.settings, undefined);
  const named = namedCard(naming, { key: own, url: item?.url }, 'internal');
  const filed = naming.filed !== undefined;
  return {
    key: own === undefined && !filed ? facts.card?.key : named.key,
    url: item === undefined && !filed ? facts.card?.url : WebLink.safeParse(named.url).data,
  };
}

/**
 * Builds one run list row; the ticket is named and linked as `ticketOf` says. Stages show one-based; a failed or declined run shows the step and stage it stopped at, not the end a declined card jumps to. `version` is the run's `event_count`, which every guarded write raises, so actions compare it. The total counts the stages that have steps, since steps are written as the run reaches them. A person wait needs a question; no table holds approvals yet, so none is ever needed. Spend and cap are null for a reader who may not see costs.
 * @param facts The run and what it needs of its project, requester and steps.
 * @param now The time elapsed is counted to while the run is not finished.
 * @param costs Whether the reader may see costs.
 * @returns The row.
 */
export function listItem(facts: RunFacts, now: Date, costs: boolean): RunListItem {
  const { run } = facts;
  const stopped =
    run.status === 'failed' || declinedRun(run.status, failureCodeOf(run.failure).failureCode);
  const current = stopped ? stoppedStep(facts.steps) : currentStep(facts.steps);
  const detail = run.park_reason ?? failureText(run.failure) ?? current?.name ?? '';
  const { key, url } = ticketOf(facts);
  return {
    runId: run.id,
    version: run.event_count,
    state: run.status,
    ticket: (run.ticket ?? '').slice(0, 40),
    title: run.title.slice(0, 200),
    detail: detail.slice(0, 300),
    needs: run.waiting_on === 'person' ? 'question' : null,
    who: (facts.requester ?? run.trigger_key).slice(0, 120),
    project: facts.project,
    stage: {
      current: current === undefined ? 0 : current.stage + 1,
      total: Math.max(0, ...facts.steps.map((step) => step.stage + 1)),
    },
    costCents: costs ? cents(run.spent_micro_usd) : null,
    budgetCents:
      !costs || run.budget_micro_usd === Number.MAX_SAFE_INTEGER
        ? null
        : cents(run.budget_micro_usd),
    elapsedSeconds: secondsBetween(run.started_at, run.finished_at ?? now),
    createdAt: run.created_at.toISOString(),
    startedAt: run.started_at?.toISOString() ?? null,
    finishedAt: run.finished_at?.toISOString() ?? null,
    ...(url === undefined ? {} : { ticketUrl: url }),
    ...(key === undefined ? {} : { ticketKey: key.slice(0, 40) }),
    source: sourcePattern.exec(run.trigger_key)?.[1] ?? '',
    ...(facts.origin === undefined ? {} : { origin: facts.origin }),
    ...(facts.revision === undefined ? {} : { revision: facts.revision }),
    ...endingOf(facts, current),
  };
}

/**
 * Says what a run came to beyond its state: a merged run that waits for its deploy, what became of its pull request, a card Edgar declined or only answered for an outside author, a pull request that waits on a person, or a newer revision that took over once the run ended.
 * @param facts The run, its pull request's end and whether a newer revision started.
 * @returns The outcome, or undefined when the state says it all.
 */
export function outcomeOf(facts: RunFacts): RunOutcome | undefined {
  const { run } = facts;
  if (run.status === 'waiting' && run.wait_signal === deploySignal) return 'deploying';
  if (facts.pullEnd !== undefined) return facts.pullEnd;
  if (declinedRun(run.status, failureCodeOf(run.failure).failureCode)) return 'declined';
  if (run.status === 'waiting' && run.wait_signal === pullSignal) return 'review';
  return run.finished_at !== null && facts.replaced === true ? 'replaced' : undefined;
}

/**
 * Builds what a row says about how a run ended or waits: its outcome, the step a failed or declined run stopped at, when a wait on a person began, whose request the card is, whom the card belongs to and the pull request the run opened.
 * @param facts The run and what is known of its pull request and ticket.
 * @param current The step the run is at.
 * @returns The fields, each only when it is known.
 */
function endingOf(facts: RunFacts, current: StepBrief | undefined) {
  const { run } = facts;
  const outcome = outcomeOf(facts);
  const behalf = StoredBehalf.safeParse(run.input);
  const owner = StoredOwner.safeParse(run.input);
  const stopped = run.status === 'failed' || outcome === 'declined';
  const onPerson =
    run.status === 'waiting' &&
    (run.waiting_on === 'person' ||
      (run.waiting_on === 'signal' && run.wait_signal === pullSignal));
  const since = onPerson ? current?.started_at : undefined;
  return {
    ...(outcome === undefined ? {} : { outcome }),
    ...(stopped && current !== undefined ? { stoppedAt: current.name.slice(0, 120) } : {}),
    ...(since === undefined || since === null ? {} : { waitingSince: since.toISOString() }),
    ...(behalf.success ? { onBehalf: behalf.data.item.requestedBy.name.slice(0, 200) } : {}),
    ...(owner.success
      ? {
          ticketOwner: { ...owner.data.item.owner, name: owner.data.item.owner.name.slice(0, 200) },
        }
      : {}),
    ...(facts.pullUrl === undefined ? {} : { pullUrl: facts.pullUrl }),
    ...(facts.branch === undefined ? {} : { branch: facts.branch.slice(0, 255) }),
  };
}

/**
 * Builds the run page header; no table holds approvals yet, so that is null.
 * @param facts The run and what it needs of its project, requester and steps.
 * @param now The time elapsed is counted to while the run is not finished.
 * @param costs Whether the reader may see costs.
 * @param question The open question of the step the run waits at, if any.
 * @returns The run detail.
 */
export function runDetail(
  facts: RunFacts,
  now: Date,
  costs: boolean,
  question: z.output<typeof OpenQuestion> | null = null,
): OutputOf<'runsGet'> {
  const { run } = facts;
  return {
    ...listItem(facts, now, costs),
    workflow: run.workflow.slice(0, 120),
    failure: failureText(run.failure)?.slice(0, 2000) ?? null,
    ...failureCodeOf(run.failure),
    retryOf: run.retry_of,
    question,
    approval: null,
  };
}

/**
 * Reads the pull request address a step stored, as a draft step, any step after it and a revision's steps do, or the last step of a run that only asked for a review.
 * @param output The step's stored output.
 * @returns The https address, or undefined when the output holds none.
 */
export function pullUrlOf(output: JsonValue | null): string | undefined {
  const stored = StoredPull.safeParse(output);
  return stored.success ? stored.data : undefined;
}
