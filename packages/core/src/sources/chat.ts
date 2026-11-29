import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';
import type { Trust } from './feeder';
import type { UntrustedText } from './fence';

/** One answer a question offers. */
export interface ChatOption {
  readonly id: string;
  readonly label: string;
}

/** What an `ask` notice wants: one of a few answers, the recommended one marked, or a decision on one version of something. */
export type ChatAsk =
  | {
      readonly kind: 'question';
      readonly questionId: string;
      readonly options: readonly ChatOption[];
      readonly recommended: string | undefined;
    }
  | { readonly kind: 'approval'; readonly approvalId: string; readonly version: number };

/** Who did something in a chat: their chat id, their address when the chat shares it, and whether they are on the team. */
export interface ChatActor {
  readonly id: string;
  readonly email: string | undefined;
  readonly trust: Trust;
}

/** What a person did in a chat; `thread` is the thread a notifier post returned, or the one to reply under. */
export type ChannelEvent =
  | {
      readonly kind: 'answer';
      readonly questionId: string;
      readonly optionId: string | undefined;
      readonly text: UntrustedText | undefined;
      readonly actor: ChatActor;
      readonly thread: string;
    }
  | {
      readonly kind: 'approval';
      readonly approvalId: string;
      readonly version: number;
      readonly decision: 'approve' | 'deny';
      readonly actor: ChatActor;
      readonly thread: string;
    }
  | {
      readonly kind: 'message';
      readonly text: UntrustedText;
      readonly actor: ChatActor;
      readonly thread: string;
      /** The message's own id in the chat, which keys the card it files, so a message heard twice files one card and two mentions in one thread file two. */
      readonly id: string;
      /** True when the message starts its thread, as a mention or a direct message does; false for a reply under Edgar's own post. */
      readonly opens: boolean;
    };

/** What the handler did with an event: took it, or refused it, as for an outside actor, a stale version or a person not allowed; the channel closes an ask only for an accepted event. */
export type ChannelOutcome = 'accepted' | 'refused';

/** Hears people in a chat: answers by button, thread reply or direct message, approvals, and other messages. */
export interface Channel {
  /** Hears events until the signal aborts, reconnecting on its own; it ends early only on a failure retrying cannot fix. A handler must not reject. */
  readonly listen: (
    handler: (event: ChannelEvent) => Promise<ChannelOutcome>,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Posts plain text under a thread an event named. */
  readonly reply: (
    thread: string,
    text: string,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
}
