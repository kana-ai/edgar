import type { Scope } from '@edgar/access';
import type { ThreadChannel } from '@edgar/extension-workflows';
import type { OutputOf } from '@edgar/contracts';
import {
  err,
  fence,
  microUsd,
  ok,
  problem,
  projectId,
  untrusted,
  type MemberId,
  type MicroUsd,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { createRun, type Workflow } from '@edgar/engine';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler, ParsedOf } from '../http/pipeline';
import { runFacts, threadHistory, workspaceFacts } from './facts';
import { seesCosts, visibleProjects } from './projects';
import { chatTriggerPrefix } from './format';
import { memberOf } from './access';
import { targetOf, type Target } from './target';

/**
 * The answer workflow's name, as the comment intake starts it.
 * shortcut: a copy of the engine's own name; import it from @edgar/engine once the comment intake is on main.
 */
const answerWorkflow = 'card.answer';

/** What the chat handlers need: the database, the release a sent message's run names, and the `[limits] chat_answer_usd` cap of one answer, absent for none. */
export interface ChatDependencies {
  readonly database: Database;
  readonly release: string;
  readonly chatAnswerUsd?: number | undefined;
}

/**
 * The card.answer workflow a chat message's run is pinned to, so a worker that runs card.answer claims it.
 * shortcut: the fingerprint is copied from card.answer's step shape, since the API process holds no workflow; read it from cardAnswer of @edgar/extension-workflows once the API process may load it (extensions/workflows/tests/conversation/answer.test.ts guards the copy).
 */
export const answerPin = {
  name: answerWorkflow,
  fingerprint: 'ed13a5eaba51906545babaa4a5218987c6722825a8dab32549eb6b88172d5d3d',
} as const satisfies Pick<Workflow, 'name' | 'fingerprint'>;

/** A chat run has a day to answer. */
const answerSeconds = 86_400;

/**
 * Reads the money cap of one chat answer: `[limits] chat_answer_usd` when the workspace sets it, else none, as a feed's runs have none.
 * @param chatAnswerUsd The cap in dollars, if the workspace sets one.
 * @returns The cap in micro-dollars.
 */
export function answerBudget(chatAnswerUsd: number | undefined): MicroUsd {
  return microUsd.parse(
    chatAnswerUsd === undefined ? Number.MAX_SAFE_INTEGER : Math.round(chatAnswerUsd * 1_000_000),
  );
}

/** What the answerer reads besides the message, from Edgar's records at send time: the facts of the workspace or the run, and the thread so far, empty before its first answer. */
interface Brief {
  readonly facts: string;
  readonly history: string;
}

/** Everything one send writes from: who sends, what, where, what the answerer reads with it, its money cap, the release, and the chat channel an ask was heard on, if it was. */
interface Sending {
  readonly member: MemberId;
  readonly email: string;
  readonly input: ParsedOf<'chatSend'>;
  readonly channel: ThreadChannel | undefined;
  readonly target: Target;
  readonly brief: Brief;
  readonly budget: MicroUsd;
  readonly release: string;
}

/**
 * Reads what the answerer gets with a message: the facts of the run it is about, else of the projects the sender sees, and the thread so far.
 * @param database The typed database.
 * @param scope Who sends.
 * @param member The sender.
 * @param target Where the message goes.
 * @returns The brief, or the database failure.
 */
async function briefOf(
  database: Database,
  scope: Scope,
  member: MemberId,
  target: Target,
): Promise<Result<Brief, Problem>> {
  const visible = await visibleProjects(database, scope);
  if (!visible.ok) return visible;
  const runId = target.run?.id ?? null;
  const facts =
    runId === null
      ? await workspaceFacts(database, visible.value, new Date(), seesCosts(scope))
      : await runFacts(database, runId, seesCosts(scope));
  if (!facts.ok) return facts;
  const history = await threadHistory(database, { member, runId }, visible.value);
  return history.ok ? ok({ facts: facts.value, history: history.value }) : history;
}

/**
 * The input of a chat message's card.answer run: the message as a comment from source ui, its text fenced as untrusted, the run it is about, its in-app thread as the item, the facts and thread so far the answerer reads, whether it is a workspace question, and the chat channel an ask was heard on.
 * @param sending The send.
 * @param threadId The thread it went to.
 * @returns The run input.
 */
function answerInput(sending: Sending, threadId: string): JsonValue {
  const { messageId, text } = sending.input;
  return {
    trust: 'team',
    commentId: `ui:${messageId}`,
    author: { id: sending.member, email: sending.email },
    body: fence(untrusted(text), `chat message ${messageId}`),
    ...(sending.target.run === null ? {} : { runId: sending.target.run.id }),
    source: 'ui',
    item: { mount: 'ui', upstreamId: threadId, url: `/chat?thread=${threadId}` },
    facts: sending.brief.facts,
    ...(sending.brief.history === '' ? {} : { history: sending.brief.history }),
    workspace: sending.target.workspace,
    ...(sending.channel === undefined ? {} : { channel: sending.channel }),
  };
}

/**
 * Writes one send in one transaction: a message id already taken answers its first send again for its sender and is refused for anyone else; otherwise the thread is made or moved to the top, one card.answer run starts once per message id, and the message is kept with that run.
 * @param open The transaction.
 * @param sending The send.
 * @returns Where the message went and its run, or error_chat_message_taken.
 */
async function sendIn(
  open: DatabaseTransaction,
  sending: Sending,
): Promise<Result<OutputOf<'chatSend'>, Problem>> {
  const { member, input, target } = sending;
  const { messageId } = input;
  const taken = await open
    .selectFrom('chat_messages')
    .select(['thread_id', 'member_id', 'answer_run_id'])
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (taken !== undefined)
    return taken.member_id === member && taken.answer_run_id !== null
      ? ok({ threadId: taken.thread_id, messageId, runId: taken.answer_run_id, started: false })
      : err(problem(errors, 'error_chat_message_taken', { message: messageId }));
  const thread = await open
    .insertInto('chat_threads')
    .values({ member_id: member, run_id: target.run?.id ?? null })
    .onConflict((conflict) =>
      conflict.constraint('chat_threads_member_run_key').doUpdateSet({ updated_at: sql`now()` }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  const created = await createRun(open, {
    projectId: projectId.parse(target.projectId),
    workflow: answerPin,
    release: sending.release,
    triggerKey: `${chatTriggerPrefix}${messageId}`,
    title: `Chat: ${input.text.split('\n', 1)[0] ?? ''}`.slice(0, 120),
    ticket: target.run?.ticket ?? null,
    requestedBy: member,
    budget: sending.budget,
    deadline: new Date(Date.now() + answerSeconds * 1000),
    settings: { mode: 'feeder_team', thread: thread.id },
    input: answerInput(sending, thread.id),
    actor: { kind: 'member', id: member },
  });
  await open
    .insertInto('chat_messages')
    .values({
      id: messageId,
      thread_id: thread.id,
      member_id: member,
      project_id: target.projectId,
      body: input.text,
      answer_run_id: created.runId,
    })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  return ok({ threadId: thread.id, messageId, runId: created.runId, started: created.created });
}

/**
 * Builds the send handler: a signed-in operator asks Edgar in Chat, which starts one read-only card.answer run per message id, carrying the facts Edgar's records hold and the thread so far; the answer shows on the message once the run's answer step stored it. A viewer reads Chat and cannot send.
 * @param dependencies The database, the release and the cap of one answer.
 * @returns The handler.
 */
export function createChatSend(dependencies: ChatDependencies): Handler<'chatSend'> {
  const ask = createChatAsk(dependencies);
  return async (input, context) => ask(context.scope, input, undefined);
}

/** Sends a chat message as a member, from the web app or from a chat channel an ask was heard on. */
export type ChatAsk = (
  scope: Scope,
  input: ParsedOf<'chatSend'>,
  channel: ThreadChannel | undefined,
) => Promise<Result<OutputOf<'chatSend'>, Problem>>;

/**
 * Builds the send of a chat message as a member, which the web app's send and an ask heard on a chat channel share; the ask's run carries the channel, so its answer goes back there.
 * @param dependencies The database, the release and the cap of one answer.
 * @returns The send.
 */
export function createChatAsk(dependencies: ChatDependencies): ChatAsk {
  const { database, release } = dependencies;
  const budget = answerBudget(dependencies.chatAnswerUsd);
  return async (scope, input, channel) => {
    const member = memberOf(scope);
    if (member === undefined) return err(problem(errors, 'error_chat_member_only'));
    const target = await targetOf(database, scope, input);
    if (!target.ok) return target;
    const brief = await briefOf(database, scope, member, target.value);
    if (!brief.ok) return brief;
    const { email } = scope;
    const sending = {
      member,
      email,
      input,
      channel,
      target: target.value,
      brief: brief.value,
      budget,
      release,
    };
    return transaction(database, async (open) => sendIn(open, sending));
  };
}
