import type { MicroUsd, ProjectId } from '@edgar/core';
import type { Workflow } from '../steps/define';
import type { Routing } from './routes';
import type { FeedSettings } from './sync';
import type { TrustRules } from './trust';

/** The feed a comment came from, as the poll tick claimed it, and the mount it was read from when that is not the feed's own: the forge that holds a watched pull request, so a reply goes back there; `home` names the project that owns the feed when the comment's runs start in the project a card moved to. */
export interface CommentFeed {
  readonly feed_id: string;
  readonly project_id: ProjectId;
  readonly extension: string;
  readonly mount?: string;
  readonly name: string;
  readonly slug: string;
  readonly kind: string;
  readonly created_at: Date;
  readonly settings: FeedSettings;
  readonly home?: ProjectId;
}

/** What a comment's runs get: the workflows this release runs, who is on the team, the release, the budget, the deadline, the routing of each mount several projects share, and the extension kind of every mount, which decides a run's trust again when a comment picks its card back up. */
export interface CommentOptions {
  readonly workflows: readonly Workflow[];
  readonly access: Omit<TrustRules, 'project' | 'kind' | 'teamIncidents' | 'teamAuthors'>;
  readonly release: string;
  readonly budget: MicroUsd;
  readonly deadlineSeconds: number;
  readonly routes?: ReadonlyMap<string, Routing> | undefined;
  readonly kinds: ReadonlyMap<string, string>;
}
