import { fromThrowing, untrusted, type ChannelEvent, type ChatActor } from '@edgar/core';
import { z } from 'zod';
import { ButtonValue } from '../format/ask';
import { threadOf } from '../notifier/thread';
import type { OpenAsk } from './asks';

const id = z.string().min(1).max(40);
const timestamp = z.string().regex(/^[0-9]{10}\.[0-9]{6}$/);

/** One Socket Mode envelope: its type, the id to acknowledge, and what it carries. */
export const Envelope = z.looseObject({
  type: z.string().max(40),
  envelope_id: z.string().min(1).max(200).optional(),
  payload: z.unknown().optional(),
});

/** A Socket Mode envelope, as read. */
export type Envelope = z.output<typeof Envelope>;

const Identified = z.looseObject({ event_id: z.string().min(1).max(200) });

/**
 * Builds a check that tells a new envelope from one Slack sent again, such as after a reconnect: an event by its event id, anything else by its envelope id, remembering the last 1000.
 * @returns The check: false for an envelope already seen; one with neither id is always new.
 */
export function firstSight(): (envelope: Envelope) => boolean {
  const seen = new Set<string>();
  return (envelope) => {
    const event = Identified.safeParse(envelope.payload);
    const key = event.success ? event.data.event_id : envelope.envelope_id;
    if (key === undefined) return true;
    if (seen.has(key)) return false;
    if (seen.size >= 1000) seen.delete(seen.values().next().value ?? '');
    seen.add(key);
    return true;
  };
}

const MessageEvent = z.looseObject({
  type: z.enum(['message', 'app_mention']),
  channel: id,
  user: id,
  text: z.string().min(1).max(40_000),
  ts: timestamp,
  thread_ts: timestamp.optional(),
  parent_user_id: id.optional(),
  channel_type: z.string().max(20).optional(),
  bot_id: z.string().max(40).optional(),
  subtype: z.string().max(60).optional(),
});

const Callback = z.looseObject({ event: MessageEvent });

const Typed = z.looseObject({ event: z.looseObject({ type: z.string().max(60) }) });

/**
 * Reads the type of the event an envelope carries, such as app_mention, for the log.
 * @param payload The envelope's payload.
 * @returns The event type, or undefined when the payload carries none.
 */
export function eventTypeOf(payload: unknown): string | undefined {
  const parsed = Typed.safeParse(payload);
  return parsed.success ? parsed.data.event.type : undefined;
}

const Actions = z.looseObject({
  type: z.literal('block_actions'),
  user: z.looseObject({ id }),
  container: z.looseObject({
    channel_id: id,
    message_ts: timestamp,
    thread_ts: timestamp.optional(),
  }),
  actions: z
    .array(z.looseObject({ value: z.string().max(2000) }))
    .min(1)
    .max(5),
});

/** What a person did, before Edgar knows who they are: their Slack user id, and how to finish the event once it does. */
export interface Heard {
  readonly user: string;
  readonly event: (actor: ChatActor) => ChannelEvent;
}

/**
 * Reads a button press: an answer to a question, or a decision on an approval.
 * @param payload The interactive payload.
 * @returns What the press said, or undefined for a press Edgar did not make.
 */
export function pressed(payload: unknown): Heard | undefined {
  const parsed = Actions.safeParse(payload);
  if (!parsed.success) return undefined;
  const { user, container, actions } = parsed.data;
  const thread = threadOf(container.channel_id, container.thread_ts ?? container.message_ts);
  const json = fromThrowing(
    (): unknown => JSON.parse(actions[0]?.value ?? ''),
    () => undefined,
  );
  const value = ButtonValue.safeParse(json.ok ? json.value : undefined);
  if (!value.success) return undefined;
  const press = value.data;
  if (press.k === 'answer') {
    const [questionId, optionId] = [press.q, press.o];
    return {
      user: user.id,
      event: (actor) => ({ kind: 'answer', questionId, optionId, text: undefined, actor, thread }),
    };
  }
  const [approvalId, version, decision] = [press.a, press.v, press.d];
  return {
    user: user.id,
    event: (actor) => ({ kind: 'approval', approvalId, version, decision, actor, thread }),
  };
}

/** A mention of a Slack user, as Slack writes it in a message. */
const mentionMarkup = /<@[A-Z0-9]+>/g;

/**
 * Reads which message replies in which thread; Slack sends a mention as two events of one message.
 * @param payload The events API payload.
 * @returns The message and its thread, or undefined for a message outside a thread and anything else.
 */
export function replyOf(
  payload: unknown,
): { readonly id: string; readonly thread: string } | undefined {
  const parsed = Callback.safeParse(payload);
  if (!parsed.success) return undefined;
  const { channel, ts, thread_ts: parent } = parsed.data.event;
  return parent === undefined
    ? undefined
    : { id: threadOf(channel, ts), thread: threadOf(channel, parent) };
}

/**
 * Reads a message: a reply under an open question is its answer, as written, the thread's newest question when it holds several, a reply under Edgar's own post or a direct message or mention is a message, its text without the mentions of Slack users, and anything else is not for Edgar. A mention inside a thread opens a card of its own and replies in that thread; Slack also sends it as a channel message, which is left to the mention so it is heard once.
 * shortcut: a mention inside a thread carries only its own words, not the thread's earlier messages; read the thread too once an ask needs what was said before it.
 * @param payload The events API payload.
 * @param self Edgar's own Slack user id.
 * @param asks The open asks.
 * @returns What the message said, or undefined when it is not for Edgar.
 */
export function said(payload: unknown, self: string, asks: readonly OpenAsk[]): Heard | undefined {
  const parsed = Callback.safeParse(payload);
  if (!parsed.success) return undefined;
  const message = parsed.data.event;
  if (message.bot_id !== undefined || message.subtype !== undefined || message.user === self) {
    return undefined;
  }
  const text = untrusted(message.text);
  const parent =
    message.thread_ts !== undefined && message.thread_ts !== message.ts
      ? message.thread_ts
      : undefined;
  const thread = threadOf(message.channel, parent ?? message.ts);
  const id = threadOf(message.channel, message.ts);
  const said = (event: Heard['event']): Heard => ({ user: message.user, event });
  const mention = message.type === 'app_mention';
  const open =
    parent === undefined
      ? undefined
      : asks.findLast((ask) => ask.thread === thread && ask.kind === 'question');
  if (open !== undefined) {
    if (mention) return undefined;
    const questionId = open.id;
    return said((actor) => ({
      kind: 'answer',
      questionId,
      optionId: undefined,
      text,
      actor,
      thread,
    }));
  }
  const direct = message.type === 'message' && message.channel_type === 'im';
  const asked = untrusted(message.text.replace(mentionMarkup, '').trim());
  if (mention || (direct && parent === undefined)) {
    return said((actor) => ({ kind: 'message', text: asked, actor, thread, id, opens: true }));
  }
  const mentioned = !direct && message.text.includes(`<@${self}>`);
  return parent !== undefined && message.parent_user_id === self && !mentioned
    ? said((actor) => ({ kind: 'message', text: asked, actor, thread, id, opens: false }))
    : undefined;
}
