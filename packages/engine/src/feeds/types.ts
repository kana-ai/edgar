import {
  feedPosition,
  projectId,
  type FeedItem,
  type Feeder,
  type MicroUsd,
  type ProjectId,
  type RunId,
} from '@edgar/core';
import { z } from 'zod';
import type { CardNames } from '../delivery/public';
import type { Names } from './mirror';
import type { Workflow } from '../steps/define';
import type { ProjectFeed, RouteNote, Routing } from './routes';
import { feedSettings } from './sync';
import type { CommitChecks, CommitVerdict } from './commits';
import type { FixChecks, Sighting } from './recurrence';
import type { TrustRules } from './trust';

/** A feeder and the extension it comes from, such as github, which decides whether its author ids are GitHub ids. */
export interface MountedFeeder {
  readonly feeder: Feeder;
  readonly kind: string;
}

/** What one poll tick needs: the feeders by mount, the workflows this release runs, who is on the team, what each run gets, the bounds of the tick, the routing of each mount several projects share, and what a sighting of a fixed card is checked against, with no checks a sighting linking to its card's run as any new version does; the forges a shared mount's routing asks which project's repository holds an item's commit, none asking nothing; and the extension kind of every mount, so a run files a card only for an item that is no card on its tracker; and how each tracker mount's cards are named by key, so an item that answers requests and names a card there uses that card by its id, none naming no card. */
export interface PollOptions {
  readonly feeders: ReadonlyMap<string, MountedFeeder>;
  readonly workflows: readonly Workflow[];
  readonly access: Omit<TrustRules, 'project' | 'kind' | 'teamIncidents' | 'teamAuthors'>;
  readonly release: string;
  readonly budget: MicroUsd;
  readonly deadlineSeconds: number;
  readonly timeoutSeconds: number;
  readonly maxPages: number;
  readonly signal: AbortSignal;
  readonly routes?: ReadonlyMap<string, Routing> | undefined;
  readonly fixes?: FixChecks | undefined;
  readonly commits?: CommitChecks | undefined;
  readonly kinds: ReadonlyMap<string, string>;
  readonly cardNames?: CardNames | undefined;
}

/** A sighting that started no run while the run that fixed its card writes back nowhere, so nobody was told: the item, the fixed run and why. */
export interface UntoldNote {
  readonly item: string;
  readonly run: RunId;
  readonly reason: string;
}

/** What one tick did to one feed: pages committed, items stored, runs started, how it ended, the items of a shared mount that routed nowhere or whose labels named two projects, the sightings told to no card, the items closed upstream again on a person's earlier word, and the mount held back for a forge's answer, when there were any; `takenCheck` is the code of the failure that kept the tick from learning which waiting cards a person took. */
export interface PollTally {
  readonly feed: string;
  readonly pages: number;
  readonly stored: number;
  readonly started: number;
  readonly outcome: 'caught_up' | 'more' | 'lost' | 'failed';
  readonly routing?: readonly RouteNote[];
  readonly untold?: readonly UntoldNote[];
  readonly renewed?: readonly string[];
  readonly takenCheck?: string;
  readonly held?: { readonly mount: string; readonly since: string; readonly reason: string };
}

/** What the items of one page are routed with: each project's feed on the polled mount, by slug, what the forges said about each item's commit, found before the page's transaction, the routes worth logging, the sightings of fixed cards decided before the page's transaction, those told to no card, the items closed upstream again, the cards the page's items name, by tracker, read before the page's transaction, and the filed cards the page read that no person handed back, which a person's edit may pick back up. */
export interface PageRoutes {
  readonly feeds: ReadonlyMap<string, ProjectFeed>;
  readonly holders: ReadonlyMap<string, CommitVerdict>;
  readonly names: Names | undefined;
  readonly notes: RouteNote[];
  readonly sightings: ReadonlyMap<string, Sighting>;
  readonly untold: UntoldNote[];
  readonly renewed: string[];
  readonly edits: StoredItem[];
}

/** Where an item goes: the feed of the project that runs it, none when it routes nowhere, and the route worth logging, if any. */
export interface Target {
  readonly feed: PolledFeed | undefined;
  readonly note: RouteNote | undefined;
}

/** What one committed page did. */
export interface PageTally {
  readonly stored: number;
  readonly started: number;
  readonly notes: readonly RouteNote[];
  readonly untold: readonly UntoldNote[];
  readonly renewed: readonly string[];
}

export const claimedFeed = z.strictObject({
  feed_id: z.uuid(),
  position: feedPosition.nullable(),
  version: z.int().min(1),
  failures: z.int().min(0),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  settings: feedSettings,
  poll_seconds: z.int().min(10),
  slug: z.string(),
  created_at: z.date(),
});

export type ClaimedFeed = z.output<typeof claimedFeed>;

/** A claimed feed with its mount's extension kind; `home`, when set, is the project that owns the feed while its run starts in `project_id`, a project the item's card was moved to that reads no feed of the mount. */
export type PolledFeed = ClaimedFeed & { readonly kind: string; readonly home?: ProjectId };

export type StoredItem = Omit<FeedItem, 'title' | 'body' | 'comments' | 'links'> & {
  readonly title: string;
  readonly body: string;
  readonly comments: readonly string[];
  readonly links: readonly string[];
};
