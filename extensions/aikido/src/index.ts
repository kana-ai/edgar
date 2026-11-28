import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { session } from './client/token';
import { aikidoFeeder } from './feeder/poll';

export { session, type Session, type SessionContext } from './client/token';
export { aikidoFeeder, type AikidoFeedContext } from './feeder/poll';

/** The host of each Aikido region. */
const regions = {
  eu: 'app.aikido.dev',
  us: 'app.us.aikido.dev',
  au: 'app.au.aikido.dev',
  me: 'app.me.aikido.dev',
} as const satisfies Record<string, string>;

/** Aikido: open security issues, one work item per issue group, archived when the group is fixed, ignored or snoozed. */
export const aikido = defineExtension({
  name: 'aikido',
  version: '0.1.0',
  options: z.strictObject({ region: z.enum(['eu', 'us', 'au', 'me']).default('eu') }).prefault({}),
  environment: z.object({
    AIKIDO_CLIENT_ID: z.string().min(1).max(200),
    AIKIDO_CLIENT_SECRET: z.string().max(500).pipe(secret),
  }),
  hosts: ['app.aikido.dev', 'app.us.aikido.dev', 'app.au.aikido.dev', 'app.me.aikido.dev'],
  feeder: ({ options, environment, fetch }) => {
    const base = `https://${regions[options.region]}`;
    const clientId = environment.AIKIDO_CLIENT_ID;
    const clientSecret = environment.AIKIDO_CLIENT_SECRET;
    const reader = session({ fetch, clientId, clientSecret, base, now: Date.now });
    return aikidoFeeder({ session: reader, app: base, now: Date.now });
  },
});
