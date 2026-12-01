import {
  err,
  ok,
  type ExtensionState,
  type Fetcher,
  type HealthState,
  type Logger,
  type Notice,
  type NoticeDelivery,
  type Notifier,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { sendgrid } from '../client/api';
import { mailOf } from '../format/message';
import { budgetQuietNow, rememberBudget, rememberSent, unrecorded, wasSent } from './sent';

/**
 * Tells whether a mount's on list asks for a notice: its kind, or for a health notice `health` or its own state.
 * @param on The mount's on list.
 * @param notice The notice.
 * @returns True when the notice is sent.
 */
function wanted(on: readonly (Notice['kind'] | HealthState)[], notice: Notice): boolean {
  if (on.includes(notice.kind)) return true;
  return notice.kind === 'health' && on.includes(notice.state);
}

/** What the email notifier needs: who gets the mail and for which notices, the key and sender, the host's fetcher, the mount's state and its logger. */
export interface EmailContext {
  readonly options: {
    readonly to: readonly string[];
    readonly on: readonly (Notice['kind'] | HealthState)[];
  };
  readonly environment: {
    readonly SENDGRID_API_KEY: Secret;
    readonly EDGAR_EMAIL_FROM: string;
  };
  readonly fetch: Fetcher;
  readonly state: ExtensionState;
  readonly log: Logger;
}

/**
 * Sends one mail of a notice to every address, and remembers its operation id once SendGrid accepted it or may have, after a server fault or no answer, so a retry finds it and never sends the mail twice. A mail that may have gone and cannot be remembered fails for good, since a retry would send it again; an accepted mail needs no record, since nothing retries it.
 * @param context The addresses, the key, the sender, the fetcher, the state and the logger.
 * @param delivery The notice and its operation id.
 * @param signal Cancels the send.
 * @returns Nothing once accepted, or SendGrid's failure.
 */
async function send(
  context: EmailContext,
  delivery: NoticeDelivery,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const mail = mailOf(delivery.notice);
  const body = {
    personalizations: [{ to: context.options.to.map((email) => ({ email })) }],
    from: { email: context.environment.EDGAR_EMAIL_FROM, name: 'EDGAR' },
    subject: mail.subject,
    content: [
      { type: 'text/plain', value: mail.text },
      { type: 'text/html', value: mail.html },
    ],
    custom_args: { edgar_operation: delivery.operationId },
  };
  const key = context.environment.SENDGRID_API_KEY;
  const target = context.options.to.join(',');
  const sent = await sendgrid({ fetch: context.fetch, key, body, target }, signal);
  if (!sent.ok && sent.error.progress !== 'sent_without_answer') return sent;
  const kept = await rememberSent(context.state, delivery.operationId);
  if (kept.ok) return sent;
  if (!sent.ok) return err(unrecorded(sent.error, kept.error));
  context.log.warn('email send not remembered', { code: kept.error.code });
  return sent;
}

/**
 * Sends a budget notice at most once an hour: one inside the hour is dropped, and the time is kept only once SendGrid accepted the mail, so a failed send holds nothing back.
 * @param context The addresses, the key, the sender, the fetcher, the state and the logger.
 * @param delivery The budget notice and its operation id.
 * @param signal Cancels the send.
 * @returns Nothing once sent or held back, or the failure.
 */
async function sendBudget(
  context: EmailContext,
  delivery: NoticeDelivery,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const quiet = await budgetQuietNow(context.state, Date.now());
  if (!quiet.ok) return quiet;
  if (quiet.value) return ok(undefined);
  const sent = await send(context, delivery, signal);
  if (!sent.ok) return sent;
  const kept = await rememberBudget(context.state, Date.now());
  if (!kept.ok) context.log.warn('email budget send not remembered', { code: kept.error.code });
  return ok(undefined);
}

/**
 * Builds the email notifier of one mount: each notice of a kind in `on` is one mail to every address in `to`, and its operation id is remembered once SendGrid accepted it or may have, so a retried notice is read back instead of sent again; a budget notice is sent at most once an hour.
 * shortcut: a crash between SendGrid's 202 and the record sends one mail twice, and a mail SendGrid dropped after a server fault is not sent again; fix both when SendGrid offers an idempotency key.
 * @param context The addresses, the kinds, the key, the sender, the fetcher, the state and the logger.
 * @returns The notifier; its thread is the operation id, since a mail opens no thread; a person's notice is one mail to the address they signed in with, whatever `on` lists, since they chose it.
 */
export function emailNotifier(context: EmailContext): Notifier {
  return {
    personal: {
      channel: 'email',
      service: 'Email',
      send: (delivery, to, signal) =>
        send({ ...context, options: { ...context.options, to: [to.email] } }, delivery, signal),
      find: (delivery) => wasSent(context.state, delivery.operationId),
    },
    post: async (delivery, signal) => {
      const thread = { thread: delivery.operationId };
      const notice = delivery.notice;
      if (!wanted(context.options.on, notice)) return ok(thread);
      const budget = notice.kind === 'health' && notice.state === 'budget';
      const sent = await (budget ? sendBudget : send)(context, delivery, signal);
      return sent.ok ? ok(thread) : sent;
    },
    find: async (delivery) => {
      const sent = await wasSent(context.state, delivery.operationId);
      if (!sent.ok) return sent;
      return ok(sent.value ? { thread: delivery.operationId } : 'absent');
    },
  };
}
