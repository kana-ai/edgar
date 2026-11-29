import {
  ok,
  type ExtensionState,
  type Fetcher,
  type Logger,
  type Notice,
  type Notifier,
  type Secret,
} from '@edgar/core';
import { sendgrid } from '../client/api';
import { mailOf } from '../format/message';
import { rememberSent, wasSent } from './sent';

/** What the email notifier needs: who gets the mail and for which notices, the key and sender, the host's fetcher, the mount's state and its logger. */
export interface EmailContext {
  readonly options: {
    readonly to: readonly string[];
    readonly on: readonly Notice['kind'][];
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
 * Builds the email notifier of one mount: each notice of a kind in `on` is one mail to every address in `to`, and its operation id is remembered once SendGrid accepted it, so a retried notice is read back instead of sent again.
 * shortcut: a crash between SendGrid's 202 and the record sends one mail twice; fix it when SendGrid offers an idempotency key.
 * @param context The addresses, the kinds, the key, the sender, the fetcher, the state and the logger.
 * @returns The notifier; its thread is the operation id, since a mail opens no thread.
 */
export function emailNotifier(context: EmailContext): Notifier {
  return {
    post: async (delivery, signal) => {
      const thread = { thread: delivery.operationId };
      if (!context.options.on.includes(delivery.notice.kind)) return ok(thread);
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
      if (!sent.ok) return sent;
      const kept = await rememberSent(context.state, delivery.operationId);
      if (!kept.ok) context.log.warn('email send not remembered', { code: kept.error.code });
      return ok(thread);
    },
    find: async (delivery) => {
      const sent = await wasSent(context.state, delivery.operationId);
      if (!sent.ok) return sent;
      return ok(sent.value ? { thread: delivery.operationId } : 'absent');
    },
  };
}
