import { defineExtension, healthStates, secret, type Notice } from '@edgar/core';
import { z } from 'zod';
import { emailNotifier } from './notifier/port';

export { emailNotifier, type EmailContext } from './notifier/port';

const kinds = [
  'pulls_ready',
  'review_done',
  'question',
  'declined',
  'ended',
  'ask',
  'question_update',
  'health',
] as const satisfies readonly Notice['kind'][];

const topics = [...kinds, ...healthStates] as const;

/**
 * Email: sends the same notices as Slack, and with `health` or a health state such as `started` in `on` EDGAR's own health, one mail per notice to a fixed list of addresses, through SendGrid. `review_done` is still accepted in `on`, but a review done goes only to the person who asked for it, never to the list.
 * The addresses are deployment configuration, set per workspace in its config; nothing in this package names a real address, and its tests use example.com only.
 */
export const email = defineExtension({
  name: 'email',
  title: 'Email',
  version: '0.1.0',
  options: z.strictObject({
    to: z.array(z.email()).min(1).max(20),
    on: z
      .array(z.enum(topics))
      .min(1)
      .max(topics.length)
      .default(['pulls_ready', 'question', 'declined']),
  }),
  environment: z.object({
    SENDGRID_API_KEY: z
      .string()
      .min(1)
      .max(300)
      .regex(/^SG\./, 'use a SendGrid API key, which starts with SG.')
      .pipe(secret),
    EDGAR_EMAIL_FROM: z.email(),
  }),
  hosts: ['api.sendgrid.com'],
  notifier: emailNotifier,
});
