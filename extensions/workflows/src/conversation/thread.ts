import { fence, untrusted, upstreamId, type Fenced } from '@edgar/core';
import type { LocalContext } from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';

/** Where an ask heard on a chat channel goes back to: its thread in the chat, and the card it files when the answerer reads it as an ask for work. */
const ThreadChannel = z.strictObject({
  thread: z.string().min(1).max(300),
  card: z.strictObject({
    key: z.string().min(1).max(300),
    title: z.string().min(1).max(200),
    body: z.string().max(10_000),
  }),
});
/** Where an ask heard on a chat channel goes back to. */
export type ThreadChannel = z.infer<typeof ThreadChannel>;

/** A comment Edgar was asked about, as the comment intake hands it (D117): its id, its author, its text already fenced as untrusted, the question or run it is about, where it was written, and the thread it sits in. A chat message from the web app comes as source ui, with the id ui:<message id> and its in-app thread as the item, and carries the facts Edgar's records held when it was sent, the thread so far, and whether it is a workspace question, about no run and naming no project; a comment and a run stored before these carry none. An ask heard on a chat channel comes as a chat message that also carries its channel. A revise run's item also carries the revised card's short key, when its run kept one. */
export const ThreadInput = z.strictObject({
  trust: z.enum(['team', 'outside']),
  commentId: z.string().min(1).max(290),
  author: z.strictObject({ id: z.string().min(1), email: z.string().optional() }),
  body: z.string(),
  questionId: z.string().optional(),
  runId: z.string().optional(),
  source: z.enum(['card', 'pull', 'ui']),
  item: z.strictObject({
    mount: z.string().min(1),
    upstreamId,
    url: z.string(),
    key: z.string().optional(),
  }),
  parentId: z.string().optional(),
  facts: z.string().max(10_000).optional(),
  history: z.string().max(10_000).optional(),
  workspace: z.boolean().optional(),
  channel: ThreadChannel.optional(),
});
/** A comment Edgar was asked about. */
export type ThreadInput = z.infer<typeof ThreadInput>;

/** One reply Edgar owes in a comment's thread. */
export interface ThreadReply {
  /** reply:<commentId>, the same on every replay and in every run, so the comment is answered once. */
  readonly key: string;
  readonly item: ThreadInput['item'];
  /** The comment the reply goes under: the thread's first comment, or the asked comment when it starts the thread. */
  readonly parentId: string;
  readonly text: string;
  readonly queuedAt: Date;
  /** The chat channel the ask was heard on, when it was, and whether the answerer read it as an ask for work. */
  readonly channel?: ThreadChannel & { readonly work: boolean };
}

/** The ports a run that replies on a thread uses: card.to-pr's, plus the thread reply. */
export interface ThreadPorts extends CardPorts {
  /** Owes one reply in a comment's thread in the step's own transaction; a reply whose key was already owed is kept once. */
  readonly comment: (context: LocalContext, reply: ThreadReply) => Promise<void>;
}

/**
 * Fences the asked comment for a prompt; the intake fenced it already, and fencing again keeps a planted marker inert.
 * @param input The comment.
 * @returns The fenced comment, headed with its id.
 */
export function fencedComment(input: ThreadInput): Fenced {
  return fence(untrusted(input.body), `comment ${input.commentId}`);
}

/**
 * Owes the reply to the asked comment in its thread, once per comment id, with the chat channel it was heard on, if any.
 * @param ports The ports.
 * @param context The step's context, whose transaction the reply joins.
 * @param input The comment.
 * @param text What the reply says.
 * @param work Whether the answerer read the comment as an ask for work.
 * @returns Nothing.
 */
export async function replyTo(
  ports: ThreadPorts,
  context: LocalContext,
  input: ThreadInput,
  text: string,
  work = false,
): Promise<void> {
  const { channel } = input;
  await ports.comment(context, {
    key: `reply:${input.commentId}`,
    item: input.item,
    parentId: input.parentId ?? input.commentId,
    text,
    queuedAt: ports.now(),
    ...(channel === undefined ? {} : { channel: { ...channel, work } }),
  });
}
