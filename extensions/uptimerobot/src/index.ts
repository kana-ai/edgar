import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { session } from './client/rest';
import { uptimeFeeder } from './incidents/feeder';
import { historySource } from './incidents/history';

export { session, type Session } from './client/rest';
export { uptimeFeeder, type UptimeFeedContext } from './incidents/feeder';
export { historySource, type HistoryContext } from './incidents/history';

/** UptimeRobot: monitors that are down become incidents, one per monitor, resolved when it is back up; its downtime history is readable as logs. */
export const uptimerobot = defineExtension({
  name: 'uptimerobot',
  title: 'UptimeRobot',
  version: '0.1.0',
  options: z
    .strictObject({
      skip: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
      downAfterSeconds: z.int().min(0).max(86_400).default(0),
    })
    .prefault({}),
  environment: z.object({ UPTIMEROBOT_API_KEY: z.string().max(500).pipe(secret) }),
  hosts: ['api.uptimerobot.com'],
  logs: ({ environment, fetch }) =>
    historySource({
      session: session({ fetch, key: environment.UPTIMEROBOT_API_KEY, now: Date.now }),
      now: Date.now,
    }),
  feeder: ({ options, environment, fetch, log }) =>
    uptimeFeeder({
      session: session({ fetch, key: environment.UPTIMEROBOT_API_KEY, now: Date.now }),
      now: Date.now,
      log,
      skip: options.skip,
      downAfterSeconds: options.downAfterSeconds,
    }),
});
