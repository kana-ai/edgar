import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { session } from './client/token';
import { vantaFeeder } from './feeder/poll';

export { session, type Session, type SessionContext } from './client/token';
export { vantaFeeder, type VantaFeedContext } from './feeder/poll';

/** Vanta: failing compliance tests as work items, with their failing resources, archived when they pass again. */
export const vanta = defineExtension({
  name: 'vanta',
  version: '0.1.0',
  options: z.strictObject({}).prefault({}),
  environment: z.object({
    VANTA_CLIENT_ID: z.string().min(1).max(200),
    VANTA_CLIENT_SECRET: z.string().max(500).pipe(secret),
  }),
  hosts: ['api.vanta.com'],
  feeder: ({ environment, fetch }) => {
    const reader = session({
      fetch,
      clientId: environment.VANTA_CLIENT_ID,
      clientSecret: environment.VANTA_CLIENT_SECRET,
      base: 'https://api.vanta.com',
      now: Date.now,
    });
    return vantaFeeder({ session: reader, now: Date.now });
  },
});
