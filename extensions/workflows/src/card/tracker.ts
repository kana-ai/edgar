import { operationId, type Problem, type Slot } from '@edgar/core';
import { Jump, type CardAssignee, type CardStage, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { Announcement } from './announce';
import { partsLeftText } from '../shared/messages';
import type { errors } from '../error';
import type { CardPorts, PartPull } from '../shared/ports';
import type { Halt, RunInput } from '../shared/state';

/**
 * The cards a run answers for: its own, then each other finding its batch carries, with the suffix that keeps each card's writes apart; its own card has none, so a run stored before batches owes the same writes.
 * @param input The run input.
 * @returns Each card's id and suffix.
 */
export function cardsOf(
  input: RunInput,
): readonly { readonly target: RunInput['item']['upstreamId']; readonly suffix: string }[] {
  return [
    { target: input.item.upstreamId, suffix: '' },
    ...input.riders.map((rider) => ({ target: rider.upstreamId, suffix: `:${rider.upstreamId}` })),
  ];
}

/**
 * Names the card comment a run owes for an event: one per run, as a question's is, so a later run on the same card writes comments of its own and never takes over an earlier run's.
 * @param event The event, such as `opened`.
 * @param run The run.
 * @returns The comment's slot.
 */
export function commentSlot(event: string, run: string): Slot {
  return `comment:${event}:${run}`;
}

/** An event any comment may name: a literal or template one other than `opened`, which only an announcement posts, never a bare string that could hold it. */
type Unannounced<E extends string> = string extends E ? never : E extends 'opened' ? never : E;

/**
 * Owes one comment for an event on the card and on each other card its batch carries; the event names the slot and the write's operation, so a replay posts it once. The `opened` comment is posted only by `announced`.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param event The event, such as declined; never opened.
 * @param text What the comment says.
 * @param to With `source`, the comment goes on the item the run came from, on its feed's own mount, such as a pull request under review, in place of the tracker the run's feed names.
 * @returns Nothing.
 */
export async function comment<E extends string>(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  event: E & Unannounced<E>,
  text: string,
  to?: 'source',
): Promise<void> {
  await owedComment(ports, context, state, { event, text }, to);
}

/**
 * Tells whether a run speaks on its card: every run but a part of a change across repositories, which only reports to the run that planned the change, since the card speaks for the whole change.
 * @param state Any state with the run input.
 * @returns True when the run writes to its card.
 */
export function speaks(state: { readonly input: RunInput }): boolean {
  return state.input.part === undefined;
}

/**
 * Tells everyone of a pull request as its announcement says: the first time, the card's comment that it is open and the ready notice for the channel and the person who asked, and every time, the card's move to review; a part of a change tells nobody, as `speaks` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state Any state with the run input.
 * @param announcement The decision's announcement.
 * @returns Nothing.
 */
export async function announced(
  ports: Pick<CardPorts, 'owe' | 'now' | 'notify'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  announcement: Announcement,
): Promise<void> {
  if (!speaks(state)) return;
  const { words } = announcement;
  if (words !== undefined)
    await owedComment(ports, context, state, { event: 'opened', text: words.opened });
  await moved(ports, context, state, announcement);
  if (words !== undefined) await ports.notify(context, announcement, 'pulls_ready');
}

/**
 * Owes one comment for an event on the card and on each other card its batch carries; a part of a change owes none, as `speaks` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param said The event and what the comment says.
 * @param to With `source`, the comment goes on the item the run came from.
 * @returns Nothing.
 */
async function owedComment(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  said: { readonly event: string; readonly text: string },
  to?: 'source',
): Promise<void> {
  if (!speaks(state)) return;
  const { event, text } = said;
  for (const card of cardsOf(state.input)) {
    const write = {
      operationId: operationId(`${context.runId}:comment:${event}${card.suffix}`, 0),
      target: card.target,
      slot: commentSlot(event, context.runId),
      desired: text,
      queuedAt: ports.now(),
    };
    await ports.owe(context, write, to);
  }
}

/**
 * Owes the move of a team run's card, and of each other card its batch carries, to a stage, on its feed's own mount, where the feed's `statuses` name the state; a feed that names none moves nothing, an outside author's card, whose run never changes code, is never moved, and neither is the card of a part of a change, as `speaks` says. A move that hands the card over names who it goes to, and the card's assignee changes only where its state does.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param to The stage the card moves to, or the announcement that alone moves it to review.
 * @param assignee Who the card goes to with the move; none leaves its assignee alone.
 * @returns Nothing.
 */
export async function moved(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  to: Exclude<CardStage, 'review'> | Announcement,
  assignee?: CardAssignee,
): Promise<void> {
  if (state.input.trust !== 'team' || !speaks(state)) return;
  const stage: CardStage = to instanceof Announcement ? 'review' : to;
  const desired = assignee === undefined ? stage : JSON.stringify({ stage, assignee });
  for (const card of cardsOf(state.input)) {
    const write = {
      operationId: operationId(`${context.runId}:status:${stage}${card.suffix}`, 0),
      target: card.target,
      slot: 'status',
      desired,
      queuedAt: ports.now(),
    } as const;
    await ports.owe(context, write, 'source');
  }
}

/** How a run's end leaves its card: done when nothing is left to do, testing when a merged pull request already made its change, waiting on the person who asked when a person must act, and waiting on that person, or on nobody, when the run stopped. */
export type CardEnd = 'done' | 'testing' | 'person' | 'stopped';

/** The codes of the halts that refuse a card, every one of which must say how it leaves the card, so a new one fails to compile until it does. */
type RefusedCode = {
  [Code in keyof typeof errors]: (typeof errors)[Code]['kind'] extends 'rejected' ? Code : never;
}[keyof typeof errors];

/** How each refusing halt leaves the card: done when a person decided nothing needs to change, the person who asked for a decline, a decline that followed another part's included, and stopped for the rest. */
const refusedEnds = {
  error_flow_declined: 'person',
  error_flow_followed: 'person',
  error_flow_decided: 'done',
  error_plan_rejected: 'stopped',
  error_base_unproven: 'stopped',
  error_base_test_missing: 'stopped',
  error_verify_failed: 'stopped',
  error_dependency_unresolved: 'stopped',
  error_change_empty: 'stopped',
  error_review_unread: 'stopped',
  error_revision_stopped: 'stopped',
  error_review_blocked: 'stopped',
  error_flow_stopped: 'stopped',
  error_ci_stopped: 'stopped',
  error_catch_up_stopped: 'stopped',
  error_pull_closed: 'stopped',
  error_pull_unreviewable: 'stopped',
} as const satisfies Record<RefusedCode, CardEnd>;

/** How a halt leaves the card by its code: a change another open run already makes leaves nothing to do, and a code that refuses nothing stops; an outside author's card is never moved. */
const cardEnds: ReadonlyMap<string, CardEnd> = new Map([
  ...Object.entries(refusedEnds),
  ['error_change_covered', 'done'],
]);

/**
 * Tells how a halt leaves the run's card when its step names no kind, as cardEnds says, and stopped for any other; a step that knows its decline's kind passes it instead.
 * @param code The halt's problem code.
 * @returns The card's end.
 */
function endOf(code: string): CardEnd {
  return cardEnds.get(code) ?? 'stopped';
}

/**
 * Owes the move a run's end makes on its card: done, testing, or waiting and handed to the person who asked, or for a stopped run to that person or nobody.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param end How the run's end leaves the card.
 * @returns Nothing.
 */
async function ending(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  end: CardEnd,
): Promise<void> {
  if (end === 'done' || end === 'testing') return moved(ports, context, state, end);
  const assignee = end === 'person' ? 'requester' : 'requester-or-nobody';
  return moved(ports, context, state, 'waiting', assignee);
}

/**
 * Owes the comment that says why the run ends, under the `ended` slot the engine's own ending uses, so the card is told once, with the other pull requests of a change across repositories left open, as `partsLeftOf` says, and on the run's own card the move its end makes; then hands the problem to the last step, which stops the run with it; a failing step would roll both back.
 * @param ports The ports.
 * @param context The step's context.
 * @param state Any state with the run input.
 * @param text What the comment says.
 * @param found The problem the run ends with.
 * @param to `source` to say it where the run's item came from, such as the pull request a review is on, instead of on the card, which moves all the same, owed before the comment since the two go to different places.
 * @param end How the end leaves the card, when the problem's code alone does not tell, as a decline that found nothing to change.
 * @returns The jump to the last step.
 */
export async function halted(
  ports: CardPorts,
  context: LocalContext,
  state: { readonly input: RunInput },
  text: string,
  found: Problem,
  to?: 'source',
  end: CardEnd = endOf(found.code),
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  if (to === 'source') await ending(ports, context, state, end);
  await comment(
    ports,
    context,
    state,
    'ended',
    `${text}${await partsLeftOf(ports, context, state)}`,
    to,
  );
  if (to === undefined) await ending(ports, context, state, end);
  return new Jump('ended', { halt: found });
}

/** The part of a state that says its plan spans other repositories. */
const Spanning = z.object({ plan: z.object({ parts: z.array(z.unknown()).min(1) }) });

/** How a pull request of another repository of a change stands, in words, by how its run ended. */
const pullStands = {
  open: 'open',
  failed: 'open, though its run failed',
  closed: 'closed without a merge',
  merged: 'merged',
  declined: 'open',
  covered: 'open',
} as const satisfies Record<NonNullable<PartPull['ending']>['ending'] | 'open', string>;

/**
 * The lines the ending comment of the run that planned a change across repositories adds when the run ends while another repository still has an open pull request: every other repository's pull request with how it stands, which Edgar leaves as it is, as `partsLeftText` says. A run in one repository, a part and a run that ended before it planned add nothing and read nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state Any state with the run input.
 * @returns The lines, or nothing.
 */
export async function partsLeftOf(
  ports: Pick<CardPorts, 'partsNow'>,
  context: LocalContext,
  state: { readonly input: RunInput },
): Promise<string> {
  if (!speaks(state) || !Spanning.safeParse(state).success) return '';
  const pulls = (await ports.partsNow(context)).flatMap((part) =>
    part.url === null
      ? []
      : [
          {
            repository: part.repository,
            stands: `${part.url} (${pullStands[part.ending?.ending ?? 'open']})`,
            open: part.ending === null,
          },
        ],
  );
  return pulls.some((pull) => pull.open) ? partsLeftText(pulls) : '';
}
