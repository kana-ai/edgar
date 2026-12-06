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
import { rememberSent, unrecorded, wasSent } from './sent';

/** What `on` may still name that sends nothing any more: the reporting table sends these notice kinds to chat or to one person, and these health states are queued no longer. */
const retiredTopics: readonly (Notice['kind'] | HealthState)[] = [
  'pulls_ready',
  'review_done',
  'question',
  'declined',
  'ended',
  'ask',
  'question_update',
  'started',
  'stopped',
  'budget',
  'daily',
];

/**
 * Says whether the mount mails a notice: a health notice always, since only problems for the admins reach the list, and any other kind only when `on` names it.
 * @param on The kinds and health states the mount was given.
 * @param notice The notice.
 * @returns True when it is mailed.
 */
function wanted(on: readonly (Notice['kind'] | HealthState)[], notice: Notice): boolean {
  return notice.kind === 'health' || on.includes(notice.kind);
}

/** What the email notifier needs: who gets the mail and for which notices, where a person's own notice goes, the key and sender, the host's fetcher, the mount's state and its logger. */
export interface EmailContext {
  readonly options: {
    readonly to: readonly string[];
    readonly on: readonly (Notice['kind'] | HealthState)[];
    readonly personal: 'list' | 'self';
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
 * Sends one mail of a notice to every address, its subject led by the person it is for when it carries a person's own notice to the list, and remembers its operation id once SendGrid accepted it or may have, after a server fault or no answer, so a retry finds it and never sends the mail twice. A mail that may have gone and cannot be remembered fails for good, since a retry would send it again; an accepted mail needs no record, since nothing retries it.
 * @param context The addresses, the key, the sender, the fetcher, the state and the logger.
 * @param delivery The notice and its operation id.
 * @param signal Cancels the send.
 * @param forPerson The address of the person whose own notice the list gets instead of them, if any.
 * @returns Nothing once accepted, or SendGrid's failure.
 */
async function send(
  context: EmailContext,
  delivery: NoticeDelivery,
  signal: AbortSignal,
  forPerson?: string,
): Promise<Result<void, ProviderError>> {
  const mail = mailOf(delivery.notice, forPerson);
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
 * Builds the email notifier of one mount: each notice of a kind in `on` is one mail to every address in `to`, and its operation id is remembered once SendGrid accepted it or may have, so a retried notice is read back instead of sent again.
 * shortcut: a crash between SendGrid's 202 and the record sends one mail twice, and a mail SendGrid dropped after a server fault is not sent again; fix both when SendGrid offers an idempotency key.
 * @param context The addresses, the kinds, the key, the sender, the fetcher, the state and the logger.
 * @returns The notifier; its thread is the operation id, since a mail opens no thread; a person's notice, whatever `on` lists, is one mail to the `to` addresses naming that person under `personal: 'list'`, so nobody outside the list ever gets a mail, or to the address they signed in with under `personal: 'self'`.
 */
export function emailNotifier(context: EmailContext): Notifier {
  return {
    retired: context.options.on.filter((topic) => retiredTopics.includes(topic)),
    personal: {
      channel: 'email',
      service: 'Email',
      ...(context.options.personal === 'list' ? { listed: context.options.to } : {}),
      send: (delivery, to, signal) =>
        context.options.personal === 'self'
          ? send({ ...context, options: { ...context.options, to: [to.email] } }, delivery, signal)
          : send(context, delivery, signal, to.email),
      find: (delivery) => wasSent(context.state, delivery.operationId),
    },
    post: async (delivery, signal) => {
      const thread = { thread: delivery.operationId };
      const notice = delivery.notice;
      if (!wanted(context.options.on, notice)) return ok(thread);
      const sent = await send(context, delivery, signal);
      return sent.ok ? ok(thread) : sent;
    },
    find: async (delivery) => {
      const sent = await wasSent(context.state, delivery.operationId);
      if (!sent.ok) return sent;
      return ok(sent.value ? { thread: delivery.operationId } : 'absent');
    },
  };
}
