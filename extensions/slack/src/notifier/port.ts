import type { ExtensionState, Logger, Notifier } from '@edgar/core';
import { changeAsks, closesAsks, openAskOf } from '../channel/asks';
import { find } from './find';
import { accounts } from './people';
import { post, type SlackContext } from './post';

/** What the notifier needs beyond posting: the mount's state, where it remembers open asks, and its logger. */
export interface NotifierContext extends SlackContext {
  readonly state?: ExtensionState;
  readonly log?: Logger;
}

/**
 * Builds the Slack notifier of one mount; who is who is looked up once and kept for as long as the mount lives.
 * @param context The bot token, the host's fetcher, the mount's channels and, for asks, its state.
 * @returns The notifier; a posted ask is remembered so its answers and reminders find it, and an update that says its run stopped waiting closes it.
 */
export function slackNotifier(context: NotifierContext): Notifier {
  const people = accounts(context);
  return {
    post: async (delivery, signal) => {
      const posted = await post(context, people, delivery, signal);
      if (!posted.ok || context.state === undefined) return posted;
      const { thread } = posted.value;
      if (closesAsks(delivery.notice)) {
        const closed = await changeAsks(context.state, (asks) =>
          asks.filter((ask) => ask.thread !== thread),
        );
        if (!closed.ok) context.log?.warn('slack ask not closed', { code: closed.error.code });
        return posted;
      }
      const open = openAskOf(delivery.notice, thread, Date.now());
      if (open === undefined) return posted;
      const kept = await changeAsks(context.state, (asks) => [...asks, open]);
      if (!kept.ok) context.log?.warn('slack ask not remembered', { code: kept.error.code });
      return posted;
    },
    find: (delivery, signal) => find(context, people, delivery, signal),
  };
}
