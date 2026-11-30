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
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { notSent } from '../client/mapping';
import { errors } from '../error';
import { accounts, type Accounts } from '../notifier/people';
import { changeAsks, readAsks } from './asks';
import { eventTypeOf, firstSight, pressed, said, type Envelope, type Heard } from './events';
import { reply } from './reply';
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

/** The pieces one listen shares: its context, accounts, actor lookup and Edgar's own user id. */
interface Listening {
  readonly context: ChannelContext;
  readonly actorOf: (user: string, signal: AbortSignal) => Promise<ChatActor>;
  readonly self: string;
  readonly handler: (event: ChannelEvent) => Promise<ChannelOutcome>;
}

/**
 * Hands one envelope to the handler as an event, then closes the ask it answered when the handler accepted it; each envelope is logged by its type and event type, and each event by its kind and outcome, never by its text.
 * @param listening What this listen shares.
 * @param envelope The envelope, already acknowledged.
 * @param signal Cancels the lookups.
 * @returns Nothing; a handler that rejects is logged, a bug in the caller, and a refused event leaves its ask open.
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
    const read = await readAsks(context.state);
    if (!read.ok) context.log.warn('slack asks unreadable', { code: read.error.code });
    heard = said(envelope.payload, listening.self, read.ok ? read.value.asks : []);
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
 * Finishes a heard event with its actor, hands it to the handler, and closes the ask an accepted answer or decision settles.
 * @param listening What this listen shares.
 * @param heard What the person did.
 * @param signal Cancels the lookups.
 * @returns Nothing; a handler that rejects is logged, a bug in the caller.
 */
async function deliverHeard(
  listening: Listening,
  heard: Heard,
  signal: AbortSignal,
): Promise<void> {
  const { context, handler } = listening;
  const event = heard.event(await listening.actorOf(heard.user, signal));
  const done = await fromPromise(
    () => handler(event),
    () => undefined,
  );
  if (!done.ok) return context.log.error('slack event handler rejected', { kind: event.kind });
  context.log.info('slack event handled', { kind: event.kind, outcome: done.value });
  if (done.value === 'refused' || event.kind === 'message') return;
  const id = event.kind === 'answer' ? event.questionId : `${event.approvalId}:${event.version}`;
  const closed = await changeAsks(context.state, (asks) =>
    asks.filter((ask) => ask.thread !== event.thread || ask.id !== id),
  );
  if (!closed.ok) context.log.warn('slack ask not closed', { code: closed.error.code });
}

/**
 * Handles one envelope so its failure never stops the next: a broken state read or lookup is logged once with its code.
 * @param listening What this listen shares.
 * @param envelope The envelope, already acknowledged.
 * @param signal Cancels the lookups.
 * @returns Nothing, always.
 */
async function handleOnce(
  listening: Listening,
  envelope: Envelope,
  signal: AbortSignal,
): Promise<void> {
  const handled = await fromPromise(
    () => handle(listening, envelope, signal),
    () => problem(errors, 'error_slack_event_unhandled'),
  );
  if (!handled.ok)
    listening.context.log.error('slack event not handled', { code: handled.error.code });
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
 * @returns Nothing.
 */
async function keepReminding(
  context: ChannelContext,
  people: Accounts,
  clock: Clock,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    const checked = await fromPromise(
      () => remind(context, people, clock.now(), signal),
      () => problem(errors, 'error_slack_reminders_unchecked'),
    );
    if (!checked.ok) context.log.error('slack reminders not checked', { code: checked.error.code });
    await clock.wait(reminderCheck, signal);
  }
}

/**
 * Builds the Slack channel of one mount: Socket Mode with the app token, reminders for open asks, and who-is-who and the envelopes already seen kept for the mount, so an event Slack sends again is handled once.
 * @param context The options, both tokens and the host's ports.
 * @param clock Time; the real clock unless a test passes its own.
 * @returns The channel.
 */
export function slackChannel(context: ChannelContext, clock: Clock = systemClock): Channel {
  const people = accounts(context);
  const actorOf = actors(context);
  const fresh = firstSight();
  return {
    listen: async (handler, signal, connected = () => undefined) => {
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
      const listening: Listening = { context, actorOf, self: own.value.userId, handler };
      let chain = Promise.resolve();
      const deliver = (envelope: Envelope): void => {
        if (!fresh(envelope))
          return context.log.info('slack envelope repeated', { type: envelope.type });
        chain = chain.then(() => handleOnce(listening, envelope, stop));
      };
      const reminding = keepReminding(context, people, clock, stop);
      const result = await stayConnected(context, token, deliver, clock, stop, connected);
      inner.abort();
      await Promise.all([chain, reminding]);
      return result;
    },
    reply: (thread, text, signal) => reply(context, thread, text, signal),
  };
}
