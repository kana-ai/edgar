import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { session } from './client/token';
import { vantaFeeder } from './feeder/poll';

export { session, type Session, type SessionContext } from './client/token';
export { vantaFeeder, type VantaFeedContext } from './feeder/poll';

/** A project name or alias a test routes to. */
const projectName = z
  .string()
  .trim()
  .min(1)
  .max(80, 'keep a project name or alias to 80 characters');

/** A repository as owner/name. */
const repository = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, 'use owner/name, such as acme/tools');

/** Vanta: failing compliance tests as work items, with their failing resources, archived when they pass again; each failing resource names the project the test routes to; with upstream set, a person's word deactivates them. */
export const vanta = defineExtension({
  name: 'vanta',
  version: '0.1.0',
  options: z
    .strictObject({
      assets: z
        .record(z.string().trim().min(1).max(500), projectName)
        .refine((map) => Object.keys(map).length <= 200, 'map at most 200 assets')
        .default({}),
      defaultProject: projectName.optional(),
      internalRepositories: z.array(repository).max(50).default([]),
      upstream: z.boolean().default(false),
    })
    .prefault({}),
  environment: z.object({
    VANTA_CLIENT_ID: z.string().min(1).max(200),
    VANTA_CLIENT_SECRET: z.string().max(500).pipe(secret),
  }),
  hosts: ['api.vanta.com'],
  feeder: ({ options, environment, fetch }) => {
    const reader = session({
      fetch,
      clientId: environment.VANTA_CLIENT_ID,
      clientSecret: environment.VANTA_CLIENT_SECRET,
      base: 'https://api.vanta.com',
      now: Date.now,
      write: options.upstream,
    });
    return vantaFeeder({
      session: reader,
      now: Date.now,
      placement: { places: options.assets, defaultProject: options.defaultProject },
      internalRepositories: options.internalRepositories,
      upstream: options.upstream,
    });
  },
});
