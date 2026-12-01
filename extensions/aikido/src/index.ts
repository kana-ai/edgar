import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { session } from './client/token';
import { placelessDefault, severities } from './feeder/item';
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

/** A project name or alias a finding routes to. */
const projectName = z
  .string()
  .trim()
  .min(1)
  .max(80, 'keep a project name or alias to 80 characters');

/** Aikido: open security issues, one work item per issue group that names a place or is of a placeless type, or one per project when its places name several, archived when the group or the project's part of it is fixed, ignored or snoozed; each item's places name the project it routes to; with upstream set, a person's word ignores a finding in Aikido. */
export const aikido = defineExtension({
  name: 'aikido',
  title: 'Aikido',
  version: '0.1.0',
  options: z
    .strictObject({
      region: z.enum(['eu', 'us', 'au', 'me']).default('eu'),
      locations: z
        .record(z.string().trim().min(1).max(300), projectName)
        .refine((map) => Object.keys(map).length <= 200, 'map at most 200 locations')
        .default({}),
      defaultProject: projectName.optional(),
      minSeverity: z.enum(severities).default('low'),
      maxPerPoll: z.int().min(1).max(500).optional(),
      placelessTypes: z
        .array(z.string().trim().min(1).max(50))
        .max(20)
        .default([...placelessDefault]),
      upstream: z.boolean().default(false),
    })
    .prefault({}),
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
    return aikidoFeeder({
      session: reader,
      app: base,
      now: Date.now,
      placement: { places: options.locations, defaultProject: options.defaultProject },
      minSeverity: options.minSeverity,
      maxPerPoll: options.maxPerPoll,
      placelessTypes: options.placelessTypes,
      upstream: options.upstream,
    });
  },
});
