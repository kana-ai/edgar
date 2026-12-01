import { z } from 'zod';
import { Cursor, Identifier, Instant, Limit, ProjectSlug } from './fields';
import { RunState } from './runs';

/** A page of the signed-in person's chat threads. */
export const ChatThreadsQuery = z.strictObject({ cursor: Cursor.optional(), limit: Limit });

/** The run a chat thread is about; `ticketKey` is the card's short key, such as ENG-412, when the run kept one, `source` what started the run, the first word of its trigger key, and `origin` for a retry the source of its ticket's first run. */
export const ChatRun = z.strictObject({
  runId: Identifier,
  ticket: z.string().max(40),
  ticketKey: z.string().min(1).max(40).optional(),
  source: z.string().max(40),
  origin: z.string().min(1).max(40).optional(),
  title: z.string().max(200),
  state: RunState,
  project: ProjectSlug,
});

/** One chat thread: about the workspace when `run` is null, else about that run, with its newest message. */
export const ChatThreadItem = z.strictObject({
  threadId: Identifier,
  run: ChatRun.nullable(),
  last: z.string().max(200),
  updatedAt: Instant,
});

/** A page of chat threads, newest activity first; `nextCursor` is null on the last page. */
export const ChatThreads = z.strictObject({
  threads: z.array(ChatThreadItem).max(200),
  nextCursor: Cursor.nullable(),
});

/** A page of one thread's messages. */
export const ChatMessagesQuery = z.strictObject({
  threadId: Identifier,
  cursor: Cursor.optional(),
  limit: Limit,
});

/** One tool call the answering run made: the Edgar tool, what it worked on, how it ended, and how long it ran; null where the transcript does not say. */
const ChatToolCall = z.strictObject({
  tool: z.string().max(120),
  summary: z.string().max(120).nullable(),
  outcome: z.enum(['ok', 'error', 'outcome_unknown']).nullable(),
  durationMs: z.number().int().min(0).nullable(),
});

/** What Edgar answered: the text, what it read, whether it is sure, how long the run worked until it answered, and its tool calls in order. */
export const ChatAnswer = z.strictObject({
  text: z.string().max(3000),
  sources: z.array(z.string().max(500)).max(50),
  sure: z.boolean(),
  tookMs: z.number().int().min(0).nullable(),
  tools: z.array(ChatToolCall).max(200),
});

/** One message a person sent, with the run that answers it, its state, its answer once it finished, and what it cost, estimated at API list prices and null unless the reader is an Admin. */
export const ChatMessageItem = z.strictObject({
  messageId: Identifier,
  who: z.string().max(120),
  text: z.string().max(4000),
  project: ProjectSlug,
  createdAt: Instant,
  runId: Identifier.nullable(),
  state: RunState.nullable(),
  answer: ChatAnswer.nullable(),
  failure: z.string().max(2000).nullable(),
  costCents: z.number().int().min(0).nullable(),
});

/** One page of a thread, newest message last; `nextCursor` reads the older page before it, null at the first message. */
export const ChatMessages = z.strictObject({
  threadId: Identifier,
  run: ChatRun.nullable(),
  messages: z.array(ChatMessageItem).max(200),
  nextCursor: Cursor.nullable(),
});

/** A question for Edgar: the id the sender chose, so a repeat is kept once, the text, and the project or run it is about. */
export const ChatSendInput = z.strictObject({
  messageId: Identifier,
  text: z.string().trim().min(1).max(4000),
  project: ProjectSlug.optional(),
  runId: Identifier.optional(),
});

/** Where a sent message went and the run that answers it; `started` is false for a repeat. */
export const ChatSent = z.strictObject({
  threadId: Identifier,
  messageId: Identifier,
  runId: Identifier,
  started: z.boolean(),
});
