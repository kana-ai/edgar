import {
  err,
  fromPromise,
  ok,
  problem,
  type Channel,
  type ChannelEvent,
  type ChannelOutcome,
  type ChatActor,
  type Connector,
  type LinkedChatAccounts,
  type LiveQuestions,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { notSent } from '../client/mapping';
import { errors } from '../error';
import { accounts, type Accounts } from '../notifier/people';
import { changeAsks, isClosed, readAsks, standingOf, type OpenAsk } from './asks';
import {
  eventTypeOf,
  firstSight,
  pressed,
  replyOf,
  said,
  type Envelope,
  type Heard,
} from './events';
import { replied, reply } from './reply';
import { remind, type ReminderContext } from './remind';
import { backoff, connection, socketUrl } from './socket';

/** What the channel is built from: the mount's options, both tokens, and the host's ports. */
export interface ChannelContext extends ReminderContext {
  readonly options: { readonly reminderHours: number; readonly domains: readonly string[] };
  readonly environment: {
    readonly SLACK_BOT_TOKEN: Secret;
    readonly SLACK_APP_TOKEN?: Secret | undefined;
  };
  readonly connect: Connector;
}

/** Time for the channel: waiting, which an abort ends early, a random number and the clock; tests pass their own. */
export interface Clock {
  readonly wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly random: () => number;
  readonly now: () => number;
}

/** How often open asks are checked for a reminder: every ten minutes. */
export const reminderCheck = 600_000;

/** The real clock. */
const systemClock: Clock = {
  wait: (milliseconds, signal) =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, milliseconds);
      signal.addEventListener('abort', done, { once: true });
    }),
  random: Math.random,
  now: Date.now,
};

const Profile = z.object({
  user: z.object({ profile: z.object({ email: z.string().max(320).optional() }) }),
});

/**
 * Builds who-is-who for events: a Slack user id to their address and whether their domain is the team's, kept for the mount.
 * @param context The token, the fetcher and the team's domains.
 * @returns The lookup; a failed lookup is an outside actor with no address.
 */
function actors(
  context: ChannelContext,
): (user: string, signal: AbortSignal) => Promise<ChatActor> {
  const known = new Map<string, string | undefined>();
  const domains = new Set(context.options.domains.map((domain) => domain.toLowerCase()));
  return async (user, signal) => {
    if (!known.has(user)) {
      const request = {
        method: 'users.info',
        query: { user },
        target: undefined,
        fetch: context.fetch,
      };
      const answer = await slack(
        { ...request, token: context.environment.SLACK_BOT_TOKEN },
        signal,
      );
      const found = answer.ok ? Profile.safeParse(answer.value) : undefined;
      if (known.size >= 1000) known.delete(known.keys().next().value ?? '');
      if (answer.ok)
        known.set(user, found?.success ? found.data.user.profile.email?.toLowerCase() : undefined);
    }
    const email = known.get(user);
    const domain = email?.slice(email.lastIndexOf('@') + 1);
    return {
      id: user,
      email,
      trust: domain !== undefined && domains.has(domain) ? 'team' : 'outside',
    };
  };
}

/** The pieces one listen shares: its context, actor lookup, Edgar's own user id, the handler, the host's lookup of how questions stand, and the asks each message was judged on. */
interface Listening {
  readonly context: ChannelContext;
  readonly actorOf: (user: string, signal: AbortSignal) => Promise<ChatActor>;
  readonly self: string;
  readonly handler: (event: ChannelEvent) => Promise<ChannelOutcome>;
  readonly live: LiveQuestions | undefined;
  readonly judged: Map<string, readonly OpenAsk[]>;
}

/**
 * Reads the open asks of a thread: those kept, without the questions the host says are closed; a host that cannot tell leaves them all.
 * @param listening What this listen shares.
 * @param thread The thread.
 * @returns The asks, none when the state is unreadable.
 */
async function openAsks(listening: Listening, thread: string): Promise<readonly OpenAsk[]> {
  const { context, live } = listening;
  const read = await readAsks(context.state);
  if (!read.ok) {
    context.log.warn('slack asks unreadable', { code: read.error.code });
    return [];
  }
  const asks = read.value.asks.filter((ask) => ask.thread === thread);
  const standing = await standingOf(asks, live);
  if (!standing.ok) {
    context.log.warn('slack questions unreadable', { code: standing.error.code });
    return asks;
  }
  return asks.filter((ask) => !isClosed(ask, standing.value));
}

/**
 * Reads the open asks a message may answer, once per message for the last 1000: both events of a mention are judged on the same asks, so within one worker one of them is heard, never neither and never both.
 * @param listening What this listen shares.
 * @param payload The events API payload.
 * @returns The asks, none for a message outside a thread.
 */
async function answerable(listening: Listening, payload: unknown): Promise<readonly OpenAsk[]> {
  const { judged } = listening;
  const message = replyOf(payload);
  if (message === undefined) return [];
  const asks = judged.get(message.id) ?? (await openAsks(listening, message.thread));
  if (judged.size >= 1000) judged.delete(judged.keys().next().value ?? '');
  judged.set(message.id, asks);
  return asks;
}

/**
 * Hands one envelope to the handler as an event, then closes the approval it decided when the handler accepted it; each envelope is logged by its type and event type, and each event by its kind and outcome, never by its text.
 * @param listening What this listen shares.
 * @param envelope The envelope, already acknowledged.
 * @param signal Cancels the lookups.
 * @returns Nothing; a refused event leaves its ask open, and a throw, a bug, rejects it.
 */
async function handle(
  listening: Listening,
  envelope: Envelope,
  signal: AbortSignal,
): Promise<void> {
  const { context } = listening;
  let heard: Heard | undefined =
    envelope.type === 'interactive' ? pressed(envelope.payload) : undefined;
  if (envelope.type === 'events_api') {
    const asks = await answerable(listening, envelope.payload);
    heard = said(envelope.payload, listening.self, asks);
  }
  const event = eventTypeOf(envelope.payload);
  context.log.info('slack envelope', {
    type: envelope.type,
    event: event ?? 'none',
    heard: heard !== undefined,
  });
  if (heard === undefined) return;
  return deliverHeard(listening, heard, signal);
}

/**
 * Finishes a heard event with its actor, hands it to the handler, and closes the approval an accepted decision settles; a close that fails is only logged, since the update the run then posts in the thread closes it again. A question stays kept after an accepted answer, since its wait may refuse the words; a host with no lookup of how questions stand has it closed here, as nothing else would.
 * @param listening What this listen shares.
 * @param heard What the person did.
 * @param signal Cancels the lookups.
 * @returns Nothing; a handler that rejects, a bug, rejects it.
 */
async function deliverHeard(
  listening: Listening,
  heard: Heard,
  signal: AbortSignal,
): Promise<void> {
  const { context, handler, live } = listening;
  const event = heard.event(await listening.actorOf(heard.user, signal));
  const outcome = await handler(event);
  context.log.info('slack event handled', { kind: event.kind, outcome });
  if (outcome === 'refused' || event.kind === 'message') return;
  if (event.kind === 'answer' && live !== undefined) return;
  const id = event.kind === 'answer' ? event.questionId : `${event.approvalId}:${event.version}`;
  const closed = await changeAsks(context.state, (asks) =>
    asks.filter((ask) => ask.thread !== event.thread || ask.id !== id),
  );
  if (!closed.ok) context.log.warn('slack ask not closed', { code: closed.error.code });
}

/**
 * Tells whether connecting again can help: a refusal Slack meant, such as a bad token, cannot.
 * @param failure The failure.
 * @returns True for a temporary failure or one that got no answer.
 */
function retryable(failure: ProviderError): boolean {
  return failure.retry === 'temporary' || failure.progress === 'sent_without_answer';
}

/**
 * Keeps one Socket Mode connection up until the signal aborts, waiting longer after each failed connect and logging each one once.
 * @param context The fetcher, the connector and the logger.
 * @param token The app-level token.
 * @param deliver Takes each envelope.
 * @param clock Waiting and randomness.
 * @param signal Stops it.
 * @param greet Called each time Slack greets a connection.
 * @returns Nothing when stopped, or the failure that connecting again cannot fix.
 */
async function stayConnected(
  context: ChannelContext,
  token: Secret,
  deliver: (envelope: Envelope) => void,
  clock: Clock,
  signal: AbortSignal,
  greet: () => void,
): Promise<Result<void, ProviderError>> {
  let attempt = 0;
  while (!signal.aborted) {
    const url = await socketUrl(context.fetch, token, signal);
    if (!url.ok && !retryable(url.error)) {
      context.log.error('slack socket mode stopped', { code: url.error.code });
      return err(url.error);
    }
    const ran = url.ok ? await connection(context.connect, url.value, deliver, signal, greet) : url;
    if (signal.aborted) break;
    const greeted = ran.ok && ran.value.greeted;
    attempt = greeted ? 0 : attempt + 1;
    const delay = backoff(attempt, clock.random());
    if (!ran.ok)
      context.log.warn('slack socket mode could not connect', {
        code: ran.error.code,
        attempt,
        delay,
      });
    await clock.wait(delay, signal);
  }
  return ok(undefined);
}

/**
 * Checks open asks for reminders until the signal aborts; a pass that breaks is logged once and the next check runs as planned.
 * @param context The channel's context.
 * @param people The mount's accounts.
 * @param clock The clock.
 * @param signal Stops it.
 * @param live The host's lookup of how questions stand, if it has one.
 * @param linked The host's lookup of who linked which chat account, if it has one.
 * @returns Nothing.
 */
async function keepReminding(
  context: ChannelContext,
  people: Accounts,
  clock: Clock,
  signal: AbortSignal,
  live: LiveQuestions | undefined,
  linked: LinkedChatAccounts | undefined,
): Promise<void> {
  while (!signal.aborted) {
    const checked = await fromPromise(
      () => remind(context, people, clock.now(), signal, live, linked),
      () => problem(errors, 'error_slack_reminders_unchecked'),
    );
    if (!checked.ok) context.log.error('slack reminders not checked', { code: checked.error.code });
    await clock.wait(reminderCheck, signal);
  }
}

/**
 * Builds the Slack channel of one mount: Socket Mode with the app token, reminders for open asks, and who-is-who and the envelopes already seen kept for the mount, so an event Slack sends again is handled once.
 * Events are handled one at a time; a throw while handling one, a bug, rejects that chain, which reaches the process's fatal handler as an unhandled rejection.
 * @param context The options, both tokens and the host's ports.
 * @param clock Time; the real clock unless a test passes its own.
 * @returns The channel.
 */
export function slackChannel(context: ChannelContext, clock: Clock = systemClock): Channel {
  const people = accounts(context);
  const actorOf = actors(context);
  const fresh = firstSight();
  const judged = new Map<string, readonly OpenAsk[]>();
  return {
    service: 'Slack',
    listen: async (handler, signal, connected = () => undefined, live, linked) => {
      const token = context.environment.SLACK_APP_TOKEN;
      const operation = 'apps.connections.open';
      if (token === undefined) {
        const found = problem(errors, 'error_slack_app_token_unset');
        return err(notSent(found, { operation, target: undefined, read: false }));
      }
      const own = await people.own(signal);
      if (!own.ok) return own;
      const inner = new AbortController();
      const stop = AbortSignal.any([signal, inner.signal]);
      const listening: Listening = {
        context,
        actorOf,
        self: own.value.userId,
        handler,
        live,
        judged,
      };
      let chain = Promise.resolve();
      const deliver = (envelope: Envelope): void => {
        if (!fresh(envelope))
          return context.log.info('slack envelope repeated', { type: envelope.type });
        chain = chain.then(() => handle(listening, envelope, stop));
      };
      const reminding = keepReminding(context, people, clock, stop, live, linked);
      const result = await stayConnected(context, token, deliver, clock, stop, connected);
      inner.abort();
      await Promise.all([chain, reminding]);
      return result;
    },
    reply: (thread, text, signal, operationId) => reply(context, thread, text, signal, operationId),
    replied: (thread, operationId, signal) => replied(context, people, thread, operationId, signal),
  };
}
