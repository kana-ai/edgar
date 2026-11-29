import {
  fence,
  findingAuthor,
  placeLabels,
  untrusted,
  upstreamId,
  type FeedItem,
  type Placement,
} from '@edgar/core';
import { z } from 'zod';

/**
 * A text field Aikido may leave out or send as null.
 * @param max The most characters it may hold.
 * @returns Its schema.
 */
function optional(max: number) {
  return z.string().max(max).nullish();
}

/** One open issue of Aikido's issue export, with the fields the feeder reads; the others are dropped. */
export const Issue = z.object({
  id: z.int().min(1),
  group_id: z.int().min(1).max(2_147_483_647),
  type: z.string().min(1).max(50),
  severity: z.string().min(1).max(20),
  severity_score: z.number().min(0).max(100),
  rule: optional(500),
  affected_package: optional(500),
  affected_file: optional(2000),
  cve_id: optional(50),
  code_repo_name: optional(300),
  container_repo_name: optional(300),
  cloud_name: optional(300),
  start_line: z.int().nullish(),
  installed_version: optional(100),
  patched_versions: z.array(z.string().max(100)).max(50).nullish(),
  actionable_at: z.int().min(0),
  first_detected_at: z.int().min(0),
});

/** One open issue of Aikido's issue export. */
export type Issue = z.output<typeof Issue>;

/** The most issues of one group the body lists. */
const listedLimit = 20;

/** Aikido's severities, least first. */
export const severities = ['low', 'medium', 'high', 'critical'] as const;

/** One of Aikido's severities. */
export type Severity = (typeof severities)[number];

/**
 * Ranks a severity Aikido sends; one it may add later ranks as low.
 * @param severity The severity text.
 * @returns Its place in `severities`.
 */
function rankOf(severity: string): number {
  return Math.max(
    severities.findIndex((known) => known === severity.toLowerCase()),
    0,
  );
}

/**
 * Tells whether an issue is at least as severe as a floor.
 * @param issue The issue.
 * @param floor The least severity kept.
 * @returns True when it is kept.
 */
export function meets(issue: Issue, floor: Severity): boolean {
  return rankOf(issue.severity) >= rankOf(floor);
}

/** The issue types raised by default when a group names no repository, image or cloud: a pentest names the application it tested, not where its code lives. */
export const placelessDefault: readonly string[] = ['ai_pentest'];

/**
 * Lists the places of a group's issues: their repositories, images and clouds.
 * @param issues The issues.
 * @returns The places Aikido named.
 */
function placesOf(issues: readonly Issue[]): readonly string[] {
  return issues.flatMap((issue) =>
    [issue.code_repo_name, issue.container_repo_name, issue.cloud_name].flatMap(
      (place) => place ?? [],
    ),
  );
}

/**
 * Tells whether a group is raised: one of its issues names a repository, image or cloud, or is of a type raised without one.
 * @param issues The group's issues.
 * @param placeless The issue types raised without a place.
 * @returns True when it is raised.
 */
export function raisable(issues: readonly Issue[], placeless: readonly string[]): boolean {
  return (
    placesOf(issues).some((place) => place.trim() !== '') ||
    issues.some((issue) => placeless.includes(issue.type))
  );
}

/**
 * Says where one issue is: its repository, image or cloud, its file and line, its package, its fix and its CVE.
 * @param issue The issue.
 * @returns One line.
 */
function whereOf(issue: Issue): string {
  const place = issue.code_repo_name ?? issue.container_repo_name ?? issue.cloud_name;
  const file =
    issue.affected_file === null || issue.affected_file === undefined
      ? undefined
      : `${issue.affected_file}${issue.start_line === null || issue.start_line === undefined ? '' : `:${issue.start_line}`}`;
  const fixed = issue.patched_versions?.length
    ? `fixed in ${issue.patched_versions.join(', ')}`
    : undefined;
  const version =
    issue.installed_version === null || issue.installed_version === undefined
      ? undefined
      : `at ${issue.installed_version}`;
  return ['-', place, file, issue.affected_package, version, fixed, issue.cve_id]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' ');
}

/** Aikido's issue types that are a dependency to move, so one change may fix several of them; its code, secret and cloud findings are each worked alone. */
const dependencyTypes = new Set(['open_source', 'docker_container']);

/**
 * Builds the work item of one open Aikido issue group: its worst issue names it, its newest actionable change versions it, every place Aikido found it is fenced as data, its places become routing labels, and a dependency finding may share a change with others.
 * @param id The issue group id.
 * @param issues The group's open issues, at least one.
 * @param app The web address of the account's region.
 * @param placement The map of places to projects and the default project.
 * @returns The feed item.
 */
export function openItem(
  id: number,
  issues: readonly Issue[],
  app: string,
  placement: Placement,
): FeedItem {
  const worst = issues.reduce((top, issue) =>
    issue.severity_score > top.severity_score ? issue : top,
  );
  const changed = Math.max(
    ...issues.map((issue) => Math.max(issue.actionable_at, issue.first_detected_at)),
  );
  const headline = worst.rule ?? worst.affected_package ?? worst.cve_id ?? `issue group ${id}`;
  const places = issues.slice(0, listedLimit).map(whereOf);
  const more = issues.length - places.length;
  const body = [
    `Aikido issue group ${id}: ${issues.length} open issues, severity ${worst.severity} (score ${worst.severity_score}), type ${worst.type}.`,
    'Where Aikido found it:',
    fence(
      untrusted([...places, ...(more > 0 ? [`and ${more} more`] : [])].join('\n')),
      `aikido issue group ${id}`,
    ),
  ];
  return {
    upstreamId: upstreamId.parse(String(id)),
    version: new Date(changed * 1000).toISOString(),
    author: { id: `${findingAuthor}aikido`, email: undefined },
    title: untrusted(`${worst.severity} ${worst.type}: ${headline}`),
    body: untrusted(body.join('\n')),
    labels: ['security', worst.severity, worst.type, ...placeLabels(placesOf(issues), placement)],
    url: `${app}/issues/${id}/detail`,
    state: 'open',
    ...(dependencyTypes.has(worst.type) ? { batch: 'dependencies' } : {}),
  };
}

/**
 * Builds the work item of an Aikido issue group that is no longer open: fixed, ignored or snoozed, so its work item is archived.
 * @param id The issue group id.
 * @param seen When the feeder saw it gone, in ISO form.
 * @param app The web address of the account's region.
 * @returns The closed feed item.
 */
export function closedItem(id: number, seen: string, app: string): FeedItem {
  return {
    upstreamId: upstreamId.parse(String(id)),
    version: seen,
    author: { id: `${findingAuthor}aikido`, email: undefined },
    title: untrusted(`Aikido issue group ${id}`),
    body: untrusted(
      `Aikido issue group ${id} is no longer open: it was fixed, ignored or snoozed.`,
    ),
    labels: ['security'],
    url: `${app}/issues/${id}/detail`,
    state: 'closed',
  };
}
