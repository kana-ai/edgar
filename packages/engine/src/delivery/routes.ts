import type { NotifyEvent, QuestionUpdate } from '@edgar/core';

/** Each kind of message the engine may send people about a run or about itself. */
export type ReportEvent =
  | 'pulls_ready'
  | 'review_done'
  | 'run_finished'
  | 'question'
  | 'declined'
  | 'ask'
  | 'thread_status'
  | 'author_question'
  | 'run_stopped'
  | 'run_cancelled'
  | 'feed_problem'
  | 'admin_problem'
  | 'outage'
  | 'own_fault'
  | 'other';

/** Where one kind of message goes: `none`, the run page and the logs only; `card`, the run's card comment, which the engine owes on its own, so nothing is queued; `channel`, the chat channel the notifier names for its kind, never a mail list, and with `asker` also a direct message to the person who asked for the run, under their choices for that event, and with `email` also an email to them when those choices or a missing chat account send it there; `thread`, only the question thread it follows; `person`, only the person who asked for the run, under their choices for `event`: chat when they hear it there and linked an account, and email otherwise, never a channel; with `chat`, a chat message is one the first chat notifier sends and follows in its own thread; `admins`, only the mail list of a mail notifier, which names the workspace's admins. */
export type Route =
  | { readonly to: 'none' }
  | { readonly to: 'card' }
  | { readonly to: 'channel'; readonly asker?: NotifyEvent; readonly email?: true }
  | { readonly to: 'thread' }
  | { readonly to: 'person'; readonly event: NotifyEvent; readonly chat?: true }
  | { readonly to: 'admins' };

/** The one reporting table: where each kind of message goes, so a new kind cannot compile until it chooses, and any kind not here reaches nobody. A ready pull request is announced, and its asker hears it in chat; a review done is posted in the same channel, under the pull request's announcement when it has one, and its asker hears it in chat or by email; a request done reaches only its asker; a question only a person can answer, and a decline that needs a person, go to the questions channel once per card, and what follows goes in that thread; a question for a pull request's author reaches them alone by direct message; a stopped run is told on its card only, a cancelled run nowhere; a feed or credential problem a person must fix, and a problem only an admin can fix, such as a reached money cap, a low disk or EDGAR pausing work itself, are mailed to the admins; a self-healing outage, EDGAR's own fault and anything else stay on the run page and in the logs. */
const reports = {
  pulls_ready: { to: 'channel', asker: 'finished' },
  review_done: { to: 'channel', asker: 'finished', email: true },
  run_finished: { to: 'person', event: 'finished' },
  question: { to: 'channel' },
  declined: { to: 'channel' },
  ask: { to: 'thread' },
  thread_status: { to: 'thread' },
  author_question: { to: 'person', event: 'waiting', chat: true },
  run_stopped: { to: 'card' },
  run_cancelled: { to: 'none' },
  feed_problem: { to: 'admins' },
  admin_problem: { to: 'admins' },
  outage: { to: 'none' },
  own_fault: { to: 'none' },
  other: { to: 'none' },
} as const satisfies Record<ReportEvent, Route>;

/** A health event: what a call site says a notice about EDGAR's own health is. */
export type HealthEvent = Extract<
  ReportEvent,
  'feed_problem' | 'admin_problem' | 'outage' | 'own_fault' | 'other'
>;

/** A notice as far as its kind of message is read from it. */
export type Reported =
  | { readonly kind: 'pulls_ready' | 'review_done' | 'declined' | 'ask' | 'health' }
  | { readonly kind: 'question'; readonly personal?: true }
  | { readonly kind: 'ended'; readonly outcome: 'finished' | 'stopped' | 'cancelled' }
  | { readonly kind: 'question_update'; readonly update: QuestionUpdate };

/** The kind of message each ending of a run is. */
const endedEvents = {
  finished: 'run_finished',
  stopped: 'run_stopped',
  cancelled: 'run_cancelled',
} as const satisfies Record<Extract<Reported, { readonly kind: 'ended' }>['outcome'], ReportEvent>;

/**
 * Reads the kind of message a notice is: a question marked personal is its author's, an ending is how its run ended, an update that says a run failed or ran out of time is a stopped run, and a stored health notice is a problem for the admins, since only those are queued for a notifier.
 * @param notice The notice.
 * @returns Its kind of message.
 */
export function eventOf(notice: Reported): ReportEvent {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done':
    case 'declined':
    case 'ask':
      return notice.kind;
    case 'question':
      return notice.personal === true ? 'author_question' : 'question';
    case 'ended':
      return endedEvents[notice.outcome];
    case 'question_update': {
      const { update } = notice;
      const stopped = update.kind === 'ended' && ['failed', 'timed_out'].includes(update.outcome);
      return stopped ? 'run_stopped' : 'thread_status';
    }
    case 'health':
      return 'feed_problem';
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Reads where a kind of message goes.
 * @param event The kind of message.
 * @returns Its route.
 */
export function routeOf(event: ReportEvent): Route {
  return reports[event];
}
