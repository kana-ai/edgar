import type { ProviderError } from '../errors/provider';
import type { Problem } from '../result/problem';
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
      /** What the person wrote, without the chat's own markup for a mention of a user. */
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

/** How a question that can still take an answer stands: the question its run asks at the same wait now, itself unless the run asked again, and whether the run waits on a person there at this moment. */
export interface LiveQuestion {
  readonly current: string;
  readonly waits: boolean;
}

/** Tells which of some questions can still take an answer; an id it leaves out, such as one whose run ended or went on, is closed for good. It must not reject: a host that cannot tell returns why. */
export type LiveQuestions = (
  questionIds: readonly string[],
) => Promise<Result<ReadonlyMap<string, LiveQuestion>, Problem>>;

/** Tells which chat account each of some people linked in EDGAR, by the address they signed in with, lowercase; an address it leaves out linked none or is nobody's. It must not reject: a host that cannot tell returns why. */
export type LinkedChatAccounts = (
  emails: readonly string[],
) => Promise<Result<ReadonlyMap<string, string>, Problem>>;

/** Hears people in a chat: answers by button, thread reply or direct message, approvals, and other messages. */
export interface Channel {
  /** What people call the chat service, such as "Slack", for notices that it stopped or came back. */
  readonly service: string;
  /** Hears events until the signal aborts, reconnecting on its own, calls `connected` each time a connection is up, asks `live` which of the questions it posted still wait before it reminds about one, and asks `linked` which chat account each person to remind linked now; it ends early only on a failure retrying cannot fix. A handler must not reject. */
  readonly listen: (
    handler: (event: ChannelEvent) => Promise<ChannelOutcome>,
    signal: AbortSignal,
    connected?: () => void,
    live?: LiveQuestions,
    linked?: LinkedChatAccounts,
  ) => Promise<Result<void, ProviderError>>;
  /** Posts plain text under a thread an event named; an `operation`, when given, rides along on the post so `replied` can find it again. */
  readonly reply: (
    thread: string,
    text: string,
    signal: AbortSignal,
    operation?: string,
  ) => Promise<Result<void, ProviderError>>;
  /** Tells whether Edgar's own reply carrying this operation is already in the thread, so a reply sent again after its answer was lost is not posted twice; a channel without it cannot read its replies back. */
  readonly replied?: (
    thread: string,
    operation: string,
    signal: AbortSignal,
  ) => Promise<Result<boolean, ProviderError>>;
}

const askedPrefix = 'Asked in chat by ';

const address = '[^\\s@()[\\]]+@[^\\s@()[\\]]+';

const askedPattern = new RegExp(
  `^${askedPrefix}(?:(${address})|\\[(${address})\\]\\(mailto:(${address})\\))\\.$`,
);

/**
 * The line Edgar ends a card it files from a chat ask with, naming who asked.
 * @param email The address of whoever asked.
 * @returns The line.
 */
export function askedLine(email: string): string {
  return `${askedPrefix}${email}.`;
}

/**
 * Reads who asked from the last line of a card Edgar filed from a chat ask, as askedLine wrote it or as a tracker turned it into a mail link; a feeder trusts it only on a card Edgar's own account created, since anyone may write the same words on their own card.
 * @param body The card's text.
 * @returns The address of whoever asked, or undefined when the last line is not one Edgar wrote.
 */
export function askedBy(body: string): string | undefined {
  const last = body.trimEnd().split('\n').at(-1)?.trim() ?? '';
  const match = askedPattern.exec(last);
  if (match === null) return undefined;
  const [, plain, shown, linked] = match;
  if (plain !== undefined) return plain;
  return shown === linked ? shown : undefined;
}
