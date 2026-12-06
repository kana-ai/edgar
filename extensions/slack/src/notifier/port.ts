import {
  err,
  ok,
  problem,
  type ExtensionState,
  type Notice,
  type Notifier,
  type Problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { changeAsks, closesAsk, openAskOf } from '../channel/asks';
import { errors } from '../error';
import { direct } from './direct';
import { find } from './find';
import { accounts, lookup } from './people';
import { post, type SlackContext } from './post';
import { holds } from './thread';

/** What the notifier needs beyond posting: the mount's state, where it remembers open asks. */
export interface NotifierContext extends SlackContext {
  readonly state?: ExtensionState;
}

/** The code of a host that gives the mount no state store, where no ask is kept and nothing is left to record. */
const noStore = 'error_extension_state_unavailable';

/**
 * Records what a post in a thread changes about the open asks: an update closes the asks of the thread it closes, and an ask is remembered once.
 * @param state The mount's state.
 * @param notice The posted notice.
 * @param thread The thread of the post.
 * @returns Nothing, or the state's problem.
 */
async function settle(
  state: ExtensionState,
  notice: Notice,
  thread: string,
): Promise<Result<void, Problem>> {
  if (notice.kind === 'question_update' && notice.update.kind !== 'asked_again')
    return changeAsks(state, (asks) =>
      asks.filter((ask) => ask.thread !== thread || !closesAsk(notice, ask)),
    );
  const open = openAskOf(notice, thread, Date.now());
  if (open === undefined) return ok(undefined);
  return changeAsks(state, (asks) =>
    asks.some((ask) => ask.thread === open.thread && ask.id === open.id) ? asks : [...asks, open],
  );
}

/**
 * Records the open asks a post changes, and fails a post whose change was not recorded, so the outbox tries again: its retry finds the post and records the change then, never posting twice.
 * shortcut: a host with no state store keeps no asks, so its post succeeds with nothing recorded; drop the exception once every host gives each mount a store.
 * @param state The mount's state, if it keeps asks.
 * @param notice The posted notice.
 * @param sent The thread of the post.
 * @returns The thread, or `error_slack_ask_unrecorded`, temporary while the state is unavailable or written by another, with the state's problem as its cause.
 */
async function recorded(
  state: ExtensionState | undefined,
  notice: Notice,
  sent: { readonly thread: string },
): Promise<Result<{ readonly thread: string }, ProviderError>> {
  if (state === undefined) return ok(sent);
  const settled = await settle(state, notice, sent.thread);
  if (settled.ok || settled.error.code === noStore) return ok(sent);
  const { kind } = settled.error;
  return err({
    ...problem(errors, 'error_slack_ask_unrecorded', { thread: sent.thread }),
    retry: kind === 'unavailable' || kind === 'conflict' ? 'temporary' : 'permanent',
    progress: 'sent_without_answer',
    provider: 'edgar',
    operation: 'state.write',
    vendorCode: settled.error.code,
    target: sent.thread,
    cause: settled.error,
  });
}

/**
 * Builds the Slack notifier of one mount; who is who is looked up once and kept for as long as the mount lives.
 * @param context The bot token, the host's fetcher, the mount's channels and, for asks, its state.
 * @returns The notifier, naming the channel options left unset; a posted or found ask is remembered so its answers and reminders find it, and an update that says its run stopped waiting closes it; a person's notice goes to them as a direct message, and a person is found by their sign-in address to link their account.
 */
export function slackNotifier(context: NotifierContext): Notifier {
  const people = accounts(context);
  const { requests, questions } = context.options;
  return {
    unset: Object.entries({ requests, questions }).flatMap(([option, channel]) =>
      channel === undefined ? [option] : [],
    ),
    personal: {
      channel: 'chat',
      service: 'Slack',
      send: (delivery, to, signal) => direct(context, people, delivery, to, signal),
      lookup: (email, signal) => lookup(context, email, signal),
      holds,
    },
    post: async (delivery, signal) => {
      const posted = await post(context, people, delivery, signal);
      return posted.ok ? recorded(context.state, delivery.notice, posted.value) : posted;
    },
    find: async (delivery, signal) => {
      const found = await find(context, people, delivery, signal);
      if (!found.ok || found.value === 'absent') return found;
      return recorded(context.state, delivery.notice, found.value);
    },
  };
}
