import { openScope, rolesOf, storedAccess, type Scope } from '@edgar/access';
import type { AccessSection } from '@edgar/configuration';
import { routes } from '@edgar/contracts';
import {
  err,
  fromPromise,
  memberId,
  ok,
  type Channel,
  type ChannelEvent,
  type ChannelOutcome,
  type LiveQuestions,
  type MemberId,
  type Problem,
  type Result,
  type SocketOpener,
} from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { enqueueHealth } from '@edgar/engine';
import { setTimeout as sleep } from 'node:timers/promises';
import { createQuestionsAnswer } from '../handlers/answers';
import { createChatAsk, type ChatAsk } from '../handlers/chat';
import { liveQuestions } from '../handlers/questions';
import type { Handler } from '../http/pipeline';
import { takeAsk, type AskDependencies } from './asks';
import type { Logger } from './logger';

/** What a reply from a chat is answered with: who may answer, the member an email names, the web answer route's own handler, the web app's chat send an ask starts, how an ask is taken, and where refusals are logged. */
export interface ReplyDependencies {
  readonly access: () => Promise<Result<AccessSection, Problem>>;
  readonly memberOf: (email: string) => Promise<Result<MemberId | undefined, Problem>>;
  readonly answer: Handler<'questionsAnswer'>;
  readonly ask: ChatAsk;
  readonly asks: Omit<AskDependencies, 'start'>;
  readonly logger: Logger;
}

/**
 * Opens the scope of the member an email names, with the roles they hold now.
 * @param dependencies `[access]` as it stands now, and the member lookup.
 * @param email Their address.
 * @returns The scope, or why not, as a code: not_member when no active member has the email.
 */
async function scopeOf(
  dependencies: Pick<ReplyDependencies, 'access' | 'memberOf'>,
  email: string,
): Promise<Result<Scope, string>> {
  const member = await dependencies.memberOf(email);
  if (!member.ok) return err(member.error.code);
  if (member.value === undefined) return err('not_member');
  const access = await dependencies.access();
  if (!access.ok) return err(access.error.code);
  const scope = openScope(member.value, email, rolesOf(access.value, email));
  return scope.ok ? ok(scope.value) : err(scope.error.code);
}

/**
 * Builds how an ask starts its chat answer: as the member the email names, through the web app's own chat send.
 * shortcut: a person asks from a chat only once they have signed in to Edgar, so their member row exists; create members from chat addresses when teams ask before signing in.
 * @param dependencies `[access]`, the member lookup and the chat send.
 * @returns The start.
 */
function startOf(dependencies: ReplyDependencies): AskDependencies['start'] {
  return async (email, ask) => {
    const scope = await scopeOf(dependencies, email);
    if (!scope.ok) return scope;
    const { messageId, text, channel } = ask;
    const sent = await dependencies.ask(scope.value, { messageId, text }, channel);
    return sent.ok ? ok(undefined) : err(sent.error.code);
  };
}

/** What Edgar says in an answer's thread when it cannot take the answer, by why: who answered, or the code the answer route refused it with; every refusal is said, so an answer is never dropped in silence. */
export const refusalLines: Readonly<Record<string, string>> = {
  error_question_closed: 'This question is closed: the run already moved on.',
  error_question_superseded:
    'This question is closed: the run already moved on. Answer the latest message in this thread.',
  error_answer_option_unknown:
    'This answer is no longer offered. Answer the latest message in this thread.',
  not_member:
    "I can't take this answer: your Slack address is not an EDGAR member's. Sign in to EDGAR once with that address, or ask an Admin to add it in Settings, Access, then answer again.",
  outside: 'I take answers only from colleagues in this workspace.',
  no_email:
    "I can't take this answer: Slack shares no email address for your account. Answer on the run's page instead.",
  unreadable: "I couldn't read this answer. Press one of the buttons, or reply with words.",
};

/** What Edgar says for a refusal no line names, so the person still knows the question is open. */
export const refusedLine =
  "I couldn't take this answer, so the question is still open. Answer it on the run's page.";

/** An answer a person gave in a chat. */
type ChatAnswer = Extract<ChannelEvent, { readonly kind: 'answer' }>;

/**
 * Answers a question from a chat the way the web answer route does, as the member the actor's email names; an outsider, a person with no address, no member row or no role, and an answer the route cannot read are refused before it.
 * shortcut: a person answers from a chat only once they have signed in to Edgar, so their member row exists; create members from chat addresses when teams answer before signing in.
 * @param dependencies Who may answer, the member lookup and the answer route.
 * @param event The answer.
 * @param signal Ends the answer when the worker stops.
 * @returns Nothing, or why it was refused, as a code or a short reason; never the person or their text.
 */
async function answered(
  dependencies: ReplyDependencies,
  event: ChatAnswer,
  signal: AbortSignal,
): Promise<Result<void, string>> {
  const email = event.actor.email;
  if (event.actor.trust === 'outside') return err('outside');
  if (email === undefined) return err('no_email');
  const { questionId, optionId, text } = event;
  const input = routes.questionsAnswer.input.safeParse({ questionId, optionId, text });
  if (!input.success) return err('unreadable');
  const scope = await scopeOf(dependencies, email);
  if (!scope.ok) return scope;
  const done = await dependencies.answer(input.data, { scope: scope.value, signal });
  return done.ok ? ok(undefined) : err(done.error.code);
}

/**
 * Builds the handler a channel hears people with: an answer goes through the web answer route, and one it cannot take is told why in its thread, whoever sent it and whatever refused it; a mention or direct message starts a chat answer, which answers it in its thread or files it as a card; an approval is refused.
 * shortcut: an approval is refused, since there is no approvals table yet; decide it here once there is one.
 * @param dependencies Who may answer, the member lookup, the answer route and the logger.
 * @param signal Ends answers when the worker stops.
 * @returns The handler; an expected failure is refused, and a throw, a bug, rejects it so it reaches the process's fatal handler.
 */
export function replyHandler(
  dependencies: ReplyDependencies,
  signal: AbortSignal,
): (event: ChannelEvent) => Promise<ChannelOutcome> {
  return async (event) => {
    switch (event.kind) {
      case 'answer': {
        const done = await answered(dependencies, event, signal);
        if (done.ok) return 'accepted';
        dependencies.logger.log('warn', 'chat answer refused', { reason: done.error });
        await dependencies.asks.reply(event.thread, refusalLines[done.error] ?? refusedLine);
        return 'refused';
      }
      case 'message':
        return takeAsk({ ...dependencies.asks, start: startOf(dependencies) }, event);
      case 'approval':
        return 'refused';
      default:
        event satisfies never;
        throw new Error('unreachable');
    }
  };
}

/**
 * Tells whether an email may ask for work from a chat: an operator or admin of the workspace or of some project, as a card's author must be for its run to change code.
 * @param access `[access]`.
 * @param email The asker's address.
 * @returns True when one of their roles acts.
 */
export function mayAsk(access: AccessSection, email: string): boolean {
  const roles = rolesOf(access, email);
  return [roles.workspace, ...roles.projects.values()].some(
    (role) => role === 'operator' || role === 'admin',
  );
}

/**
 * Finds the active member an email names.
 * @param database The worker's database.
 * @returns The lookup: the member's id, undefined when no active member has the email, or the database failure.
 */
function membersOf(database: Database): ReplyDependencies['memberOf'] {
  return async (email) => {
    const row = await read(database, (reader) =>
      reader
        .selectFrom('members')
        .select('id')
        .where('email', '=', email)
        .where('archived_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    return ok(row.value === undefined ? undefined : memberId.parse(row.value.id));
  };
}

/** Whether a worker's chat listener is stopped now, which service it hears, and the code it stopped with; hearReplies is its one writer, and the engine's check reads it. */
export interface ReplyState {
  readonly service: string;
  stopped: boolean;
  code: string | undefined;
}

/** What a listener notice names: the release and the chat service. */
interface Spoken {
  readonly release: string;
  readonly service: string;
}

/** What keeps the listener going: where it logs, its state, how it tells which questions still wait, how an outage and its end are reported, and how it waits before it listens again. */
export interface ReplyCare {
  readonly logger: Logger;
  readonly state: ReplyState;
  readonly live: LiveQuestions;
  readonly unwell: (code: string | undefined) => Promise<void>;
  readonly well: () => Promise<void>;
  readonly pause: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

/** How long the listener waits after its first stop in a row; each stop in a row doubles it. */
const restartMilliseconds = 5000;

/** The longest the listener waits between listens; a listen that lasted longer starts the count again. */
const restartCapMilliseconds = 10 * 60 * 1000;

/**
 * Says how a stopped chat listener stands, for the engine's check.
 * @param state The listener's state.
 * @returns The warning while it is stopped, or undefined.
 */
export function repliesWarning(state: ReplyState): string | undefined {
  if (!state.stopped) return undefined;
  return `${state.service} replies stopped (${state.code ?? 'no code'}); listening again on its own`;
}

/**
 * Hears people on the workspace's channel until the signal aborts. A listen that ends early, with a failure or a throw, is logged by its code only, marks the listener stopped and is reported once per outage; the listener then waits, 5 seconds doubling up to 10 minutes, and listens again, and a listen that lasted longer than 10 minutes starts the wait again at 5 seconds. The listener counts as stopped until a listen connects again, and the end of each outage is reported once.
 * @param channel The channel, or undefined when none listens.
 * @param handler What each event is handed to.
 * @param signal Stops listening.
 * @param care Where stops are logged, the state, the outage report and the wait.
 * @returns Once listening ended.
 */
export async function hearReplies(
  channel: Channel | undefined,
  handler: (event: ChannelEvent) => Promise<ChannelOutcome>,
  signal: AbortSignal,
  care: ReplyCare,
): Promise<void> {
  if (channel === undefined) return;
  const { logger, state, live } = care;
  let stops = 0;
  let told = Promise.resolve();
  const connected = (): void => {
    if (!state.stopped) return;
    state.stopped = false;
    state.code = undefined;
    logger.log('info', 'chat replies on', {});
    told = care.well();
  };
  while (!signal.aborted) {
    const began = Date.now();
    const heard = await fromPromise(
      () => channel.listen(handler, signal, connected, live),
      () => undefined,
    );
    await told;
    if (signal.aborted) return;
    const code = heard.ok && !heard.value.ok ? heard.value.error.code : undefined;
    stops = Date.now() - began > restartCapMilliseconds ? 1 : stops + 1;
    const wait = Math.min(restartCapMilliseconds, restartMilliseconds * 2 ** (stops - 1));
    state.stopped = true;
    state.code = code;
    logger.log('error', 'chat replies stopped', {
      ...(code === undefined ? {} : { code }),
      retrySeconds: wait / 1000,
    });
    if (stops === 1) await care.unwell(code);
    await care.pause(wait, signal);
  }
}

/**
 * Starts hearing replies on the workspace's channel, answering through the web answer route and starting asks as chat answers.
 * @param sources The channel, or undefined when none listens.
 * @param options The database, the release, `[access]`, the `[limits] chat_answer_usd` cap of one answer, and the logger.
 * @param signal Stops listening; the worker aborts it on stop.
 * @returns The listening, which settles once it ended, and the listener's state, which the engine's check reads.
 */
export function startReplies(
  sources: { readonly channel: Channel | undefined },
  options: {
    readonly database: Database;
    readonly release: string;
    readonly access: AccessSection;
    readonly chatAnswerUsd: number | undefined;
    readonly logger: Logger;
  },
  signal: AbortSignal,
): { readonly heard: Promise<void>; readonly state: ReplyState } {
  const { channel } = sources;
  const { database, release, access, chatAnswerUsd, logger } = options;
  const state: ReplyState = {
    service: channel?.service ?? 'Chat',
    stopped: false,
    code: undefined,
  };
  const answer = createQuestionsAnswer({ database, release, access });
  const ask = createChatAsk({ database, release, chatAnswerUsd });
  const reply = async (thread: string, text: string): Promise<void> => {
    const sent = await channel?.reply(thread, text, signal);
    if (sent?.ok === false) logger.log('warn', 'chat reply not posted', { code: sent.error.code });
  };
  const now = () => read(database, (reader) => storedAccess(reader, access));
  const asking = async (email: string) => {
    const current = await now();
    return current.ok && mayAsk(current.value, email);
  };
  const asks = { mayAsk: asking, reply, logger };
  const memberOf = membersOf(database);
  const handler = replyHandler({ access: now, memberOf, answer, ask, asks, logger }, signal);
  const pause = async (milliseconds: number, stop: AbortSignal): Promise<void> => {
    const slept = await fromPromise(
      () => sleep(milliseconds, undefined, { signal: stop }),
      () => undefined,
    );
    if (!slept.ok) return;
  };
  const live = liveQuestions(database);
  const said = { release, service: state.service };
  const unwell = (code: string | undefined) => reportStop(database, said, code, logger);
  const well = () => reportHeard(database, said, logger);
  return {
    heard: hearReplies(channel, handler, signal, { logger, state, live, unwell, well, pause }),
    state,
  };
}

/**
 * Queues one health notice about the worker's chat listener, under its own dedupe key; a failure to queue it is only logged.
 * @param database The worker's database.
 * @param release The release, which the dedupe key names.
 * @param summary The sentences people read.
 * @param logger Where a failure is logged.
 * @returns Once queued or logged.
 */
async function queueHealth(
  database: Database,
  release: string,
  summary: string,
  logger: Logger,
): Promise<void> {
  const dedupeKey = `health:replies:${release}:${crypto.randomUUID()}`;
  const queued = await transaction(database, async (open) =>
    ok(
      await enqueueHealth(open, {
        runId: null,
        dedupeKey,
        event: 'outage',
        state: 'unhealthy',
        summary,
      }),
    ),
  );
  if (!queued.ok) logger.log('warn', 'health notice not queued', { code: queued.error.code });
}

/**
 * Queues one health notice that the worker stopped hearing the chat service, so a person learns of it by email even while the chat is down; each outage calls it once, under its own dedupe key, and a failure to queue it is only logged.
 * @param database The worker's database.
 * @param said The release and the chat service, which the notice names.
 * @param code The code the listener stopped with, if any.
 * @param logger Where a failure is logged.
 * @returns Once queued or logged.
 */
export async function reportStop(
  database: Database,
  said: Spoken,
  code: string | undefined,
  logger: Logger,
): Promise<void> {
  const { release, service } = said;
  const summary = `A worker of EDGAR ${release} stopped hearing ${service}${code === undefined ? '' : ` (${code})`}, so answers and asks in ${service} wait. It listens again on its own, waiting up to 10 minutes between tries.`;
  await queueHealth(database, release, summary, logger);
}

/**
 * Queues one health notice that a worker hears the chat service again after it stopped, so whoever learned of the outage learns of its end; a failure to queue it is only logged.
 * @param database The worker's database.
 * @param said The release and the chat service, which the notice names.
 * @param logger Where a failure is logged.
 * @returns Once queued or logged.
 */
export async function reportHeard(database: Database, said: Spoken, logger: Logger): Promise<void> {
  const { release, service } = said;
  const summary = `A worker of EDGAR ${release} hears ${service} again, so answers and asks in ${service} go through.`;
  await queueHealth(database, release, summary, logger);
}

/**
 * Opens a websocket with the runtime's own client, for a mount's channel; the mount's guard checks the URL before this runs.
 * @param url The wss URL.
 * @param handlers Each text message, and the close.
 * @returns The socket.
 */
export const openSocket: SocketOpener = (url, handlers) => {
  const socket = new WebSocket(url);
  socket.addEventListener('message', (event) => {
    if (typeof event.data === 'string') handlers.message(event.data);
  });
  socket.addEventListener('close', () => {
    handlers.close();
  });
  return {
    send: (data) => {
      socket.send(data);
    },
    close: () => {
      socket.close();
    },
  };
};
