import { defineExtension, secret } from '@edgar/core';
import { slackChannel } from './channel/port';
import { z } from 'zod';
import { slackNotifier } from './notifier/port';
import { channelPattern } from './notifier/thread';

export { slackNotifier } from './notifier/port';
export { slackChannel } from './channel/port';
export { type SlackContext } from './notifier/post';

const channel = z
  .string()
  .regex(channelPattern, 'use a channel id (the C... or G... in its link), such as C0123456789');

/**
 * Slack: posts pull requests ready for review, reviews done and questions in fixed shapes, and reads back a post whose answer was lost.
 * The channel ids are deployment configuration, set per workspace in its config; nothing in this package names a real channel, and its tests use fake ids only.
 * Both channels are optional so the extension mounts with no options like every built-in; a notice for a channel left unset fails with `error_slack_channel_unset`.
 */
export const slack = defineExtension({
  name: 'slack',
  title: 'Slack',
  version: '0.1.0',
  options: z
    .strictObject({
      requests: channel.optional(),
      questions: channel.optional(),
      domains: z
        .array(
          z
            .string()
            .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'use an email domain, such as example.com'),
        )
        .max(50)
        .default([]),
      reminderHours: z.int().min(1).max(168).default(8),
    })
    .prefault({}),
  environment: z.object({
    SLACK_BOT_TOKEN: z
      .string()
      .min(1)
      .max(300)
      .regex(/^xoxb-/, 'use a bot token, which starts with xoxb-')
      .pipe(secret),
    SLACK_APP_TOKEN: z
      .string()
      .max(300)
      .regex(/^xapp-/, 'use an app-level token, which starts with xapp-')
      .pipe(secret)
      .optional(),
  }),
  hosts: ['slack.com', '*.slack.com'],
  notifier: slackNotifier,
  channel: (context) =>
    context.environment.SLACK_APP_TOKEN === undefined ? undefined : slackChannel(context),
});
