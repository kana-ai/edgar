import { defineExtension, projectName, secret } from '@edgar/core';
import { githubAppVariables } from '@edgar/extension-github';
import { z } from 'zod';
import { githubCredential, githubReader } from './client/github';
import { session } from './client/token';
import { vantaFeeder } from './feeder/poll';
import { siteChecker } from './site/check';
import { siteHost } from './site/name';

export { session, type Session, type SessionContext } from './client/token';
export { vantaFeeder, type VantaFeedContext } from './feeder/poll';

/** A repository as owner/name. */
const repository = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, 'use owner/name, such as acme/tools');

/** A website a live check may reach: a plain DNS name, with no scheme, port or path. */
const website = z
  .string()
  .max(253)
  .refine((name) => siteHost(name) !== undefined, 'use a plain host name, such as www.example.com');

/** The tests whose pull requests merged in an internal repository without an approval are deactivated in Vanta, and the reason Vanta records. */
const internalPulls = z.strictObject({
  tests: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  reason: z.string().trim().min(1).max(300),
});

/** The GitHub App's variable names. */
type AppName = 'GITHUB_APP_ID' | 'GITHUB_APP_INSTALLATION_ID' | 'GITHUB_APP_PRIVATE_KEY';

const appNames: readonly AppName[] = [
  'GITHUB_APP_ID',
  'GITHUB_APP_INSTALLATION_ID',
  'GITHUB_APP_PRIVATE_KEY',
];

/**
 * Adds an issue when a mount signs in to GitHub both ways, with the token and the App, or names only part of the App.
 * @param variables The parsed variables.
 * @param context Where the issues go.
 */
function githubIssues(
  variables: { readonly [Name in AppName | 'GITHUB_TOKEN']?: unknown },
  context: z.RefinementCtx,
): void {
  const missing = appNames.filter((name) => variables[name] === undefined);
  if (missing.length === appNames.length) return;
  if (variables.GITHUB_TOKEN !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_TOKEN'],
      message: 'set it or the three GITHUB_APP_ variables, not both',
    });
    return;
  }
  for (const name of missing)
    context.addIssue({
      code: 'custom',
      path: [name],
      message: 'set all three GITHUB_APP_ variables',
    });
}

/** Vanta: failing compliance tests as work items, with their failing resources, archived when they pass again; each failing resource names the project the test routes to; with upstream set, a person's word deactivates them, and so do internal merges of the listed tests; a failing website listed in websites is checked live. */
export const vanta = defineExtension({
  name: 'vanta',
  title: 'Vanta',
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
      internalPulls: internalPulls.optional(),
      websites: z.array(website).max(50).default([]),
    })
    .refine((options) => options.internalPulls === undefined || options.upstream, {
      message: 'internalPulls deactivates in Vanta; set upstream = true with it',
      path: ['internalPulls'],
    })
    .refine(
      (options) => options.internalPulls === undefined || options.internalRepositories.length > 0,
      { message: 'internalPulls needs the internalRepositories it names', path: ['internalPulls'] },
    )
    .prefault({}),
  environment: z
    .object({
      VANTA_CLIENT_ID: z.string().min(1).max(200),
      VANTA_CLIENT_SECRET: z.string().max(500).pipe(secret),
      GITHUB_TOKEN: z.string().max(500).pipe(secret).optional(),
      ...githubAppVariables.shape,
    })
    .superRefine(githubIssues),
  hosts: ['api.vanta.com', 'api.github.com'],
  feeder: ({ options, environment, fetch, log }) => {
    const credential = githubCredential(environment, fetch);
    const pulls = options.internalPulls;
    if (pulls !== undefined && credential === undefined)
      log.warn(
        'vanta: internalPulls needs GITHUB_TOKEN or the three GITHUB_APP_ variables; their pull requests are filed as before',
      );
    const github =
      pulls === undefined || credential === undefined
        ? {}
        : { internalPulls: pulls, github: githubReader({ fetch, credential, now: Date.now }) };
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
      site: siteChecker(options.websites),
      log,
      ...github,
    });
  },
});
