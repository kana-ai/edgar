import {
  defaultLabel,
  projectId,
  projectLabel,
  type ProjectId,
  type RepositoryName,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { feedSettings, type FeedSettings } from './sync';

/** A repository a forge mount can be asked about: the mount, its owner/name, and the branch EDGAR works on there. */
export interface RoutedRepository {
  readonly forge: string;
  readonly name: RepositoryName;
  readonly branch: string;
}

/** How a feeder mount that several projects share hands each item to one project: the projects that feed from it, in workspace order, each with the names it answers to and, when every one can be asked about, its repositories, and the default project. */
export interface Routing {
  readonly projects: readonly {
    readonly name: string;
    readonly names: readonly string[];
    readonly repositories?: readonly RoutedRepository[] | undefined;
  }[];
  readonly defaultProject?: string | undefined;
}

/** Where an item goes and by which rule; `conflict` is set when its labels named more than one project, so no label decided. */
export interface Route {
  readonly project: string | undefined;
  readonly rule: 'label' | 'text' | 'commit' | 'item-default' | 'default' | 'only' | 'nowhere';
  readonly conflict?: true;
}

/** An item of a shared mount the log should name: one that routed nowhere, whose labels named two projects, or that named a commit no forge tied to one project, with what the forges said: `none`, `several`, `unknown`, or `unasked` when no forge was asked. */
export type RouteNote = Route & {
  readonly item: string;
  readonly commit?: 'none' | 'several' | 'unknown' | 'unasked';
};

/** What a project runs an item of its mount with: its project, its feed's name and settings, and when that feed was made. */
export interface ProjectFeed {
  readonly project_id: ProjectId;
  readonly name: string;
  readonly slug: string;
  readonly settings: FeedSettings;
  readonly created_at: Date;
}

/** A project's feed row as the shared poll reads it. */
const projectFeed = z.strictObject({
  project_id: projectId,
  name: z.string(),
  slug: z.string(),
  settings: feedSettings,
  created_at: z.date(),
});

/** The part of an item routing reads. */
interface Routable {
  readonly labels: readonly string[];
  readonly title: string;
  readonly body: string;
}

/**
 * Folds a label for comparing with a name: trimmed, lower case, and without the svc: prefix.
 * @param label The label.
 * @returns The folded label.
 */
function foldLabel(label: string): string {
  const lowered = label.trim().toLowerCase();
  return lowered.startsWith(projectLabel) ? lowered.slice(projectLabel.length) : lowered;
}

/**
 * Tells whether a name stands alone in text, case aside, not inside a longer word or name.
 * @param text The text.
 * @param name The name.
 * @returns True when it appears.
 */
function named(text: string, name: string): boolean {
  const escaped = name.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, 'u').test(text);
}

/**
 * The default project, when it feeds from the mount.
 * @param routing The mount's routing.
 * @returns Its name, or undefined.
 */
function defaultOf(routing: Routing): string | undefined {
  return routing.projects.find((project) => project.name === routing.defaultProject)?.name;
}

/**
 * The project an item's own default label names, when it feeds from the mount.
 * @param labels The item's folded labels.
 * @param routing The mount's routing.
 * @returns Its name, or undefined.
 */
function itemDefaultOf(labels: ReadonlySet<string>, routing: Routing): string | undefined {
  return routing.projects.find((project) =>
    project.names.some((name) => labels.has(`${defaultLabel}${name.toLowerCase()}`)),
  )?.name;
}

/**
 * The route when neither labels, the commit nor text decide: the project the item's default label names, else the default project when it feeds from the mount, else the only project, else nowhere.
 * @param routing The mount's routing.
 * @param labels The item's folded labels.
 * @param conflict Whether the labels named more than one project.
 * @returns The route.
 */
function fallback(routing: Routing, labels: ReadonlySet<string>, conflict: boolean): Route {
  const [only, ...others] = routing.projects;
  const itemDefault = itemDefaultOf(labels, routing);
  const fallbackProject = defaultOf(routing);
  const route: Route =
    itemDefault !== undefined
      ? { project: itemDefault, rule: 'item-default' }
      : fallbackProject !== undefined
        ? { project: fallbackProject, rule: 'default' }
        : only !== undefined && others.length === 0
          ? { project: only.name, rule: 'only' }
          : { project: undefined, rule: 'nowhere' };
  return conflict ? { ...route, conflict: true } : route;
}

/**
 * Routes an item to one project the way a single queue does: a label equal to a project's name or alias, with or without svc:, wins; else the one project whose repository holds the item's commit, since a forge's answer is proof and the text is not; else exactly one name in the title and body; else the project a default:<name> label names; else the default project; else the only project. Labels that name two projects refuse to guess: the commit still decides, else they fall back the same way, flagged as a conflict.
 * @param item The item's labels, title and body.
 * @param routing The mount's routing.
 * @param holder The one project whose repository holds the item's commit, as a forge answered before the page's transaction, if any.
 * @returns The route.
 */
export function routeOf(item: Routable, routing: Routing, holder?: string): Route {
  const labels = new Set(item.labels.map(foldLabel));
  const byLabel = routing.projects.filter((project) =>
    project.names.some((name) => labels.has(name.toLowerCase())),
  );
  const [labelled, ...moreLabelled] = byLabel;
  if (labelled !== undefined && moreLabelled.length === 0)
    return { project: labelled.name, rule: 'label' };
  const byCommit: Route | undefined =
    holder === undefined ? undefined : { project: holder, rule: 'commit' };
  if (moreLabelled.length > 0)
    return byCommit === undefined
      ? fallback(routing, labels, true)
      : { ...byCommit, conflict: true };
  if (byCommit !== undefined) return byCommit;
  const text = `${item.title}\n${item.body}`.toLowerCase();
  const byText = routing.projects.filter((project) =>
    project.names.some((name) => named(text, name)),
  );
  const [mentioned, ...moreMentioned] = byText;
  if (mentioned !== undefined && moreMentioned.length === 0)
    return { project: mentioned.name, rule: 'text' };
  return fallback(routing, labels, false);
}

/**
 * The project that speaks for a shared mount when no item decides: the default project when it feeds from the mount, else the first.
 * @param routing The mount's routing.
 * @returns The project's name, or undefined for a routing with no project.
 */
export function leadOf(routing: Routing): string | undefined {
  return defaultOf(routing) ?? routing.projects[0]?.name;
}

/**
 * Finds the project that already ran a card of a shared mount, so a card stays with the project that took it even when its labels change later: the one that ran it last, since a finding can be moved to another project.
 * @param open The page's transaction.
 * @param mount The mount the card came from.
 * @param card The card's upstream id.
 * @param routing The mount's routing, whose projects are the only ones searched.
 * @returns The project's name, or undefined when none ran it.
 */
export async function ownerOf(
  open: DatabaseTransaction,
  mount: string,
  card: string,
  routing: Routing,
): Promise<string | undefined> {
  const row = await open
    .selectFrom('runs')
    .innerJoin('projects', 'projects.id', 'runs.project_id')
    .select('projects.slug')
    .where('runs.trigger_key', '=', `${mount}:${card}`)
    .where(
      'projects.slug',
      'in',
      routing.projects.map((project) => project.name),
    )
    .orderBy('runs.created_at', 'desc')
    .orderBy('runs.id', 'desc')
    .executeTakeFirst();
  return row?.slug;
}

/**
 * The feed each project of a mount runs its items with, by project slug in routing order: the polled feed for its own project, and for each other project that reads the mount, its oldest active feed on it for a workflow this release runs. Only the lead project polls a shared mount, so its feed stores each item once and these feeds decide the rest.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param routing The mount's routing, or undefined when one project reads it.
 * @param workflows The workflows this release runs.
 * @returns The feeds by project slug.
 */
export async function feedsOf(
  open: DatabaseTransaction,
  feed: ProjectFeed & { readonly extension: string },
  routing: Routing | undefined,
  workflows: readonly string[],
): Promise<ReadonlyMap<string, ProjectFeed>> {
  const others = (routing?.projects ?? []).map((project) => project.name);
  const rows = others.some((name) => name !== feed.slug)
    ? await open
        .selectFrom('feeds')
        .innerJoin('projects', 'projects.id', 'feeds.project_id')
        .select(['feeds.project_id', 'feeds.name', 'feeds.settings', 'feeds.created_at'])
        .select('projects.slug')
        .where('feeds.extension', '=', feed.extension)
        .where('projects.slug', 'in', others)
        .where('feeds.archived_at', 'is', null)
        .where('projects.archived_at', 'is', null)
        .where('feeds.status', '=', 'active')
        .where(sql<boolean>`feeds.settings->>'workflow' = ANY(${workflows}::text[])`)
        .orderBy('feeds.created_at', 'desc')
        .execute()
    : [];
  const found = new Map<string, ProjectFeed>(rows.map((row) => [row.slug, projectFeed.parse(row)]));
  found.set(feed.slug, feed);
  const order = routing === undefined ? [feed.slug] : others;
  return new Map(
    order.flatMap((slug): [string, ProjectFeed][] => {
      const each = found.get(slug);
      return each === undefined ? [] : [[slug, each]];
    }),
  );
}
