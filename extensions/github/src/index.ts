import { defineExtension } from '@edgar/core';
import { z } from 'zod';
import { githubVariables } from './client/token';
import { alertsFeeder } from './feeder/alerts';
import { githubFeeder, maximumRepositories, repositoryPattern } from './feeder/poll';
import { githubForge } from './forge/port';
import { githubTracker } from './tracker/write';

export { type GithubCredential } from './client/rest';
export {
  appCredential,
  fixedCredential,
  gitCredential,
  githubAppVariables,
  type GithubApp,
} from './client/token';
export { alertsFeeder } from './feeder/alerts';
export { githubFeeder, type GithubFeedContext } from './feeder/poll';
export { pullRequestState, type GithubPullContext } from './feeder/pulls';
export { githubForge } from './forge/port';
export { type GithubForgeContext } from './forge/request';
export { type GithubTrackerContext } from './tracker/find';
export { githubTracker } from './tracker/write';

/** GitHub: repositories, pull requests and checks, signed in with a token or as a GitHub App. */
export const github = defineExtension({
  name: 'github',
  version: '0.1.0',
  options: z
    .strictObject({
      repos: z
        .array(
          z
            .string()
            .max(140)
            .regex(repositoryPattern, 'use owner/name, such as octocat/hello-world'),
        )
        .min(1)
        .max(maximumRepositories)
        .optional(),
      label: z.string().min(1).max(50).optional(),
      feed: z.enum(['issues', 'dependabot']).default('issues'),
      upstream: z.boolean().default(false),
    })
    .refine((options) => options.feed === 'issues' || options.label === undefined, {
      message: 'label filters issues only; remove it from a mount with feed = "dependabot"',
      path: ['label'],
    })
    .refine((options) => options.feed === 'dependabot' || !options.upstream, {
      message:
        'upstream dismisses Dependabot alerts only; set it on a mount with feed = "dependabot"',
      path: ['upstream'],
    })
    .default({ feed: 'issues', upstream: false }),
  environment: githubVariables,
  hosts: ['api.github.com'],
  feeder: (context) =>
    context.options.feed === 'dependabot' ? alertsFeeder(context) : githubFeeder(context),
  tracker: githubTracker,
  forge: githubForge,
});
