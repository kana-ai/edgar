import { openScope, rolesOf } from '@edgar/access';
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
  type MemberId,
  type Problem,
  type Result,
  type SocketOpener,
} from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { createQuestionsAnswer } from '../handlers/answers';
import type { Handler } from '../http/pipeline';
import { fileAsk, type AskDependencies } from './asks';
import type { Logger } from './logger';

/** What a reply from a chat is answered with: who may answer, the member an email names, the web answer route's own handler, how an ask is filed, and where refusals are logged. */
export interface ReplyDependencies {
  readonly access: AccessSection;
  readonly memberOf: (email: string) => Promise<Result<MemberId | undefined, Problem>>;
  readonly answer: Handler<'questionsAnswer'>;
  readonly asks: AskDependencies;
  readonly logger: Logger;
}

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
  const member = await dependencies.memberOf(email);
  if (!member.ok) return err(member.error.code);
  if (member.value === undefined) return err('not_member');
  const scope = openScope(member.value, email, rolesOf(dependencies.access, email));
  if (!scope.ok) return err(scope.error.code);
  const done = await dependencies.answer(input.data, { scope: scope.value, signal });
  return done.ok ? ok(undefined) : err(done.error.code);
}

/**
 * Builds the handler a channel hears people with: an answer goes through the web answer route, and a mention or direct message is filed as a card; an approval is refused.
 * shortcut: an approval is refused, since there is no approvals table yet; decide it here once there is one.
 * @param dependencies Who may answer, the member lookup, the answer route and the logger.
 * @param signal Ends answers when the worker stops.
 * @returns The handler; it never rejects, and a failure it did not expect is logged and refused.
 */
export function replyHandler(
  dependencies: ReplyDependencies,
  signal: AbortSignal,
): (event: ChannelEvent) => Promise<ChannelOutcome> {
  return async (event) => {
    switch (event.kind) {
      case 'answer': {
        const done = await fromPromise(
          () => answered(dependencies, event, signal),
          () => undefined,
        );
        if (!done.ok) {
          dependencies.logger.log('error', 'slack answer refused', { reason: 'failed' });
          return 'refused';
        }
        if (done.value.ok) return 'accepted';
        dependencies.logger.log('info', 'slack answer refused', { reason: done.value.error });
        return 'refused';
      }
      case 'message': {
        const filed = await fromPromise(
          () => fileAsk(dependencies.asks, event, signal),
          () => undefined,
        );
        if (filed.ok) return filed.value;
        dependencies.logger.log('error', 'chat ask refused', { reason: 'failed' });
        return 'refused';
      }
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

/**
 * Hears people on the workspace's channel until the signal aborts; a listen that ends early with a failure is logged once, by its code only, and the worker goes on.
 * @param channel The channel, or undefined when none listens.
 * @param handler What each event is handed to.
 * @param signal Stops listening.
 * @param logger Where a stop is logged.
 * @returns Once listening ended.
 */
export async function hearReplies(
  channel: Channel | undefined,
  handler: (event: ChannelEvent) => Promise<ChannelOutcome>,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  if (channel === undefined) return;
  logger.log('info', 'slack replies on', {});
  const heard = await fromPromise(
    () => channel.listen(handler, signal),
    () => undefined,
  );
  if (!heard.ok) logger.log('error', 'slack replies stopped', {});
  else if (!heard.value.ok)
    logger.log('error', 'slack replies stopped', { code: heard.value.error.code });
}

/**
 * Starts hearing replies on the workspace's channel, answering through the web answer route and filing asks with the sources' filing.
 * @param sources The channel, or undefined when none listens, and the filing asks go to.
 * @param options The database, the release, `[access]` and the logger.
 * @param signal Stops listening; the worker aborts it on stop.
 * @returns Once listening ended.
 */
export function startReplies(
  sources: { readonly channel: Channel | undefined; readonly file: AskDependencies['file'] },
  options: {
    readonly database: Database;
    readonly release: string;
    readonly access: AccessSection;
    readonly logger: Logger;
  },
  signal: AbortSignal,
): Promise<void> {
  const { channel, file } = sources;
  const { database, release, access, logger } = options;
  const answer = createQuestionsAnswer({ database, release });
  const reply = async (thread: string, text: string): Promise<void> => {
    const sent = await channel?.reply(thread, text, signal);
    if (sent?.ok === false) logger.log('warn', 'chat reply not posted', { code: sent.error.code });
  };
  const asks = { mayAsk: (email: string) => mayAsk(access, email), file, reply, logger };
  const memberOf = membersOf(database);
  const handler = replyHandler({ access, memberOf, answer, asks, logger }, signal);
  return hearReplies(channel, handler, signal, logger);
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
