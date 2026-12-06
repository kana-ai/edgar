import { defineExtension } from '@edgar/core';
import { z } from 'zod';
import { githubVariables } from './client/token';
import { alertsFeeder } from './feeder/alerts';
import { githubFeeder, maximumRepositories, repositoryPattern } from './feeder/poll';
import { reviewFeeder } from './feeder/pulls';
import { logHosts } from './forge/evidence';
import { githubForge } from './forge/port';
import { searchCode } from './search/code';
import { githubTracker } from './tracker/write';

export { type GithubCredential } from './client/rest';
export { appCredential, fixedCredential, githubAppVariables, type GithubApp } from './client/token';
export { alertsFeeder } from './feeder/alerts';
export { githubFeeder, type GithubFeedContext } from './feeder/poll';
export { reviewLabel } from './forge/comments';
export { githubForge } from './forge/port';
export { type GithubForgeContext } from './forge/request';
export { type GithubTrackerContext } from './tracker/find';
export { githubTracker } from './tracker/write';

/** A team's slug, as GitHub names a team in a review request: lowercase letters, digits, hyphens and underscores. */
const teamPattern = /^[a-z0-9][a-z0-9_-]{0,99}$/;

/**
 * Whether a mount's options hand any pull request to EDGAR: a review label, review requests to its own account, review teams or mentions.
 * @param options The options.
 * @returns True when one of them is set.
 */
function handsOver(options: {
  readonly review_label?: string | undefined;
  readonly review_requests: boolean;
  readonly review_teams?: readonly string[] | undefined;
  readonly review_mentions: boolean;
}): boolean {
  return (
    options.review_label !== undefined ||
    options.review_requests ||
    options.review_teams !== undefined ||
    options.review_mentions
  );
}

/** A GitHub security advisory id, as GitHub shows it. */
const advisoryPattern = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;

/** GitHub: repositories, pull requests, checks and a read-only code search of the workspace's repositories, signed in with a token or as a GitHub App. */
export const github = defineExtension({
  name: 'github',
  title: 'GitHub',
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
      feed: z.enum(['issues', 'dependabot', 'pulls']).default('issues'),
      upstream: z.boolean().default(false),
      accepted_advisories: z
        .array(
          z
            .string()
            .regex(
              advisoryPattern,
              'use the advisory id as GitHub shows it, such as GHSA-xvch-5gv4-984h',
            ),
        )
        .min(1)
        .max(500)
        .optional(),
      review_label: z.string().min(1).max(50).optional(),
      review_requests: z.boolean().default(false),
      review_teams: z
        .array(
          z
            .string()
            .max(100)
            .regex(teamPattern, 'use the team slug as GitHub shows it, such as platform-reviewers'),
        )
        .min(1)
        .max(20)
        .optional(),
      review_mentions: z.boolean().default(false),
    })
    .refine((options) => options.feed === 'issues' || options.label === undefined, {
      message: 'label filters issues only; remove it from a mount with feed = "dependabot"',
      path: ['label'],
    })
    .refine(
      (options) => options.feed === 'dependabot' || options.accepted_advisories === undefined,
      {
        message:
          'accepted_advisories marks Dependabot alerts only; set it on a mount with feed = "dependabot"',
        path: ['accepted_advisories'],
      },
    )
    .refine((options) => options.feed === 'dependabot' || !options.upstream, {
      message:
        'upstream dismisses Dependabot alerts only; set it on a mount with feed = "dependabot"',
      path: ['upstream'],
    })
    .refine((options) => options.feed === 'pulls' || !handsOver(options), {
      message:
        'review_label, review_requests, review_teams and review_mentions pick pull requests to review; set them on a mount with feed = "pulls"',
      path: ['feed'],
    })
    .refine((options) => options.feed !== 'pulls' || handsOver(options), {
      message:
        'a mount with feed = "pulls" offers no pull request on its own; set review_label, review_requests = true, review_teams or review_mentions = true',
      path: ['review_label'],
    })
    .default({ feed: 'issues', upstream: false, review_requests: false, review_mentions: false }),
  environment: githubVariables,
  hosts: ['api.github.com', ...logHosts],
  feeder: (context) => {
    switch (context.options.feed) {
      case 'dependabot':
        return alertsFeeder(context);
      case 'pulls':
        return reviewFeeder(context);
      case 'issues':
        return githubFeeder(context);
      default:
        context.options.feed satisfies never;
        throw new Error('unreachable');
    }
  },
  tracker: githubTracker,
  forge: githubForge,
  tools: [searchCode()],
});
