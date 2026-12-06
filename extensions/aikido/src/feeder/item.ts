import {
  fence,
  findingAuthor,
  fixTarget,
  placedProject,
  placeLabels,
  projectLabel,
  untrusted,
  upstreamId,
  type FeedItem,
  type Placement,
  type Priority,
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

/** How soon a group of each worst severity wants work, in the engine's neutral words. */
const priorities = {
  low: 'low',
  medium: 'normal',
  high: 'high',
  critical: 'urgent',
} as const satisfies Record<Severity, Priority>;

/**
 * Names how soon a group wants work from its worst severity; a severity Aikido may add later names none, so the card stays normal.
 * @param severity The severity text.
 * @returns The priority, or undefined.
 */
function priorityOf(severity: string): Priority | undefined {
  const known = severities.find((each) => each === severity.toLowerCase());
  return known === undefined ? undefined : priorities[known];
}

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
 * Says where one issue is: the place given, its file and line, its package, its fix and its CVE.
 * @param issue The issue.
 * @param place The repository, image or cloud to name, if any.
 * @returns One line.
 */
function whereOf(issue: Issue, place: string | undefined): string {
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

/** The ecosystem of an open_source issue by the manifest or lock file it names, in Dependabot's words, so the same package two scanners found matches. */
const manifests: ReadonlyMap<string, string> = new Map([
  ['package.json', 'npm'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['yarn.lock', 'npm'],
  ['pnpm-lock.yaml', 'npm'],
  ['requirements.txt', 'pip'],
  ['pipfile.lock', 'pip'],
  ['poetry.lock', 'pip'],
  ['uv.lock', 'pip'],
  ['go.mod', 'go'],
  ['go.sum', 'go'],
  ['gemfile.lock', 'rubygems'],
  ['composer.lock', 'composer'],
  ['cargo.lock', 'rust'],
  ['pom.xml', 'maven'],
]);

/**
 * Names the fix target of one issue: an open_source issue's package, in its ecosystem by the file it names, in the place the item names it by, else its repository; none for any other issue, or one whose place, file or package is unknown.
 * @param entry The issue and the place to name it by.
 * @returns The fix target, or undefined.
 */
function targetOf({ issue, place }: Listed): string | undefined {
  const file = issue.affected_file?.split('/').pop()?.toLowerCase() ?? '';
  const ecosystem = manifests.get(file);
  const where = place ?? issue.code_repo_name;
  if (
    issue.type !== 'open_source' ||
    ecosystem === undefined ||
    where === null ||
    where === undefined
  )
    return undefined;
  return fixTarget(where, ecosystem, issue.affected_package ?? '');
}

/**
 * Names what one change fixes for the issues listed: the target of each, all or none, since a run that fixes some of them must not take the item; a container finding names none, as the export does not say which system its package is from.
 * @param listed The issues, each with the place to name it by.
 * @returns The item's fix targets, none when any issue has none.
 */
function targetsOf(listed: readonly Listed[]): Pick<FeedItem, 'targets'> {
  const targets = listed.map(targetOf);
  const named = targets.flatMap((target) => target ?? []);
  return named.length === 0 || named.length < targets.length
    ? {}
    : { targets: [...new Set(named)] };
}

/** An issue with the place an item names it by, if any. */
interface Listed {
  readonly issue: Issue;
  readonly place: string | undefined;
}

/** An issue with each of its places and the project that place labels. */
interface Placed {
  readonly issue: Issue;
  readonly places: readonly { readonly place: string; readonly project: string }[];
}

/**
 * Pairs each place of an issue with the project it labels, lower case and cut to the longest project name.
 * @param issue The issue.
 * @param places The map of places to projects.
 * @returns The issue and its places.
 */
export function placedOf(issue: Issue, places: Placement['places']): Placed {
  return {
    issue,
    places: placesOf([issue]).flatMap((place) => {
      const project = placedProject(place, places);
      return project === undefined ? [] : [{ place, project }];
    }),
  };
}

/**
 * Names the files a group's issues are in as the places an item names, so Edgar's own close must quote code in each of them, since ignoring the item ignores every issue it lists.
 * @param issues The item's issues.
 * @returns The places, none when some issue names no file, so a close could not cover it.
 */
function placesOfFiles(issues: readonly Issue[]): Pick<FeedItem, 'places'> {
  const files = issues.map((issue) => issue.affected_file?.trim() ?? '');
  return files.length === 0 || files.includes('') ? {} : { places: [...new Set(files)] };
}

/**
 * Builds one open work item from issues of a group: its worst issue names it, its newest actionable change versions it, every place listed is fenced as data, a dependency finding may share a change with others and names its fix targets, an item with an issue Aikido gives a patched version for says a fix exists, and says nothing of one otherwise, and its finding is its own id, which the group keeps when it opens again.
 * shortcut: an issue whose patched_versions is an empty list says nothing of a fix, since Aikido's export does not tell an empty list from an unknown one; set fixable: false for it once Aikido documents that an empty list means no fix exists.
 * @param upstream The item's upstream id.
 * @param group The issue group id.
 * @param listed The issues, at least one, each with the place to name it by.
 * @param context The web address of the account's region, the item's routing labels, and whether ignoring the item in Aikido reaches only the issues it lists, so it may name their files as its places.
 * @returns The feed item.
 */
function itemOf(
  upstream: string,
  group: number,
  listed: readonly Listed[],
  context: { readonly app: string; readonly labels: readonly string[]; readonly own: boolean },
): FeedItem {
  const issues = listed.map((entry) => entry.issue);
  const worst = issues.reduce((top, issue) =>
    issue.severity_score > top.severity_score ? issue : top,
  );
  const changed = Math.max(
    ...issues.map((issue) => Math.max(issue.actionable_at, issue.first_detected_at)),
  );
  const headline = worst.rule ?? worst.affected_package ?? worst.cve_id ?? 'an issue Aikido found';
  const priority = priorityOf(worst.severity);
  const places = listed.slice(0, listedLimit).map((entry) => whereOf(entry.issue, entry.place));
  const more = listed.length - places.length;
  const body = [
    `Aikido issue group ${group}: ${issues.length} open issues, severity ${worst.severity} (score ${worst.severity_score}), type ${worst.type}.`,
    'Where Aikido found it:',
    fence(
      untrusted([...places, ...(more > 0 ? [`and ${more} more`] : [])].join('\n')),
      `aikido issue group ${group}`,
    ),
  ];
  return {
    upstreamId: upstreamId.parse(upstream),
    version: new Date(changed * 1000).toISOString(),
    author: { id: `${findingAuthor}aikido`, email: undefined },
    title: untrusted(`${worst.severity} ${worst.type}: ${headline}`),
    body: untrusted(body.join('\n')),
    labels: ['security', worst.severity, worst.type, ...context.labels],
    url: `${context.app}/issues/${group}/detail`,
    state: 'open',
    findings: [upstream],
    ...targetsOf(listed),
    ...(context.own ? placesOfFiles(issues) : {}),
    ...(issues.some((issue) => (issue.patched_versions ?? []).length > 0) ? { fixable: true } : {}),
    ...(dependencyTypes.has(worst.type) ? { batch: 'dependencies' } : {}),
    ...(priority === undefined ? {} : { priority }),
  };
}

/**
 * Builds the work items of one open Aikido issue group: one item, with the group's id, when its places label at most one project and it was never split; else one item per project, with the id <group>:<project>, holding that project's places and only that project's label, and, when some issues name no place, one more item with the group's id that lists them once and routes by their names, so no issue is copied into every project's item. That last item names no places, since ignoring it in Aikido ignores the whole group, every project's issues included, so Edgar never closes it on its own judgment.
 * shortcut: a group splits by the names its places label, so two aliases of one project, or a place that names no project, make items of their own; map such places in `locations` to the project's name, until the feeder can see the workspace's projects.
 * @param group The issue group id.
 * @param issues The group's open issues, at least one.
 * @param context The web address of the account's region, the map of places to projects and the default project, and whether the group was split before.
 * @returns The feed items.
 */
export function openItems(
  group: number,
  issues: readonly Issue[],
  context: { readonly app: string; readonly placement: Placement; readonly split: boolean },
): readonly FeedItem[] {
  const placed = issues.map((issue) => placedOf(issue, context.placement.places));
  const projects = [...new Set(placed.flatMap((entry) => entry.places.map((at) => at.project)))];
  if (projects.length === 0 || (projects.length === 1 && !context.split)) {
    const listed = placed.map((entry) => ({ issue: entry.issue, place: entry.places[0]?.place }));
    const labels = placeLabels(placesOf(issues), context.placement);
    return [itemOf(String(group), group, listed, { app: context.app, labels, own: true })];
  }
  const parts = projects.map((project) => {
    const listed = placed.flatMap((entry) => {
      const own = entry.places.find((at) => at.project === project);
      return own === undefined ? [] : [{ issue: entry.issue, place: own.place }];
    });
    const labels = [`${projectLabel}${project}`];
    return itemOf(`${group}:${project}`, group, listed, { app: context.app, labels, own: true });
  });
  const placeless = placed.filter((entry) => entry.places.length === 0).map((entry) => entry.issue);
  if (placeless.length === 0) return parts;
  const listed = placeless.map((issue) => ({ issue, place: undefined }));
  const labels = placeLabels(placesOf(placeless), context.placement);
  return [...parts, itemOf(String(group), group, listed, { app: context.app, labels, own: false })];
}

/**
 * Builds the closed work item of an Aikido issue group that is no longer open, fixed, ignored or snoozed, or of a project that no longer has open issues in a group, so its work item is archived.
 * @param upstream The item's upstream id: the group id, or <group>:<project>.
 * @param seen When the feeder saw it gone, in ISO form.
 * @param app The web address of the account's region.
 * @returns The closed feed item.
 */
export function closedItem(upstream: string, seen: string, app: string): FeedItem {
  const [id = upstream, project] = upstream.split(':');
  return {
    upstreamId: upstreamId.parse(upstream),
    version: seen,
    author: { id: `${findingAuthor}aikido`, email: undefined },
    title: untrusted('An Aikido issue is no longer open'),
    body: untrusted(
      project === undefined
        ? `Aikido issue group ${id} is no longer open: it was fixed, ignored or snoozed.`
        : `Aikido issue group ${id} has no open issue in ${project} any more: it was fixed, ignored, snoozed or moved.`,
    ),
    labels: ['security'],
    url: `${app}/issues/${id}/detail`,
    state: 'closed',
  };
}
