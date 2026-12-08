import {
  bareName,
  fence,
  findingAuthor,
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
import type { LiveCheck } from '../site/check';
import type { Place } from './places';

/** One test of Vanta's test list, with the fields the feeder reads; the others are dropped. */
export const Test = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(500),
  lastTestRunDate: z.iso.datetime({ offset: true }),
  latestFlipDate: z.iso.datetime({ offset: true }).nullable(),
  description: z.string().max(20_000),
  failureDescription: z.string().max(20_000),
  remediationDescription: z.string().max(20_000),
  category: z.string().max(200),
  status: z.string().max(40),
  remediationStatusInfo: z
    .object({
      status: z.string().max(40),
      soonestRemediateByDate: z.string().max(40).nullable(),
      itemCount: z.number().min(0),
    })
    .nullish(),
});

/** One test of Vanta's test list. */
export type Test = z.output<typeof Test>;

/** One resource that fails a test, with the fields the feeder reads. */
export const Entity = z.object({
  id: z.string().min(1).max(200),
  displayName: z.string().max(500),
  responseType: z.string().max(200),
});

/** One resource that fails a test. */
export type Entity = z.output<typeof Entity>;

/** One resource that fails a test, with where it is when Vanta says so, and what a live check of its website found. */
export interface Resource extends Entity {
  readonly place?: Place | undefined;
  readonly live?: LiveCheck | undefined;
}

/** The resources failing one test, as far as one page of them goes. */
export interface Failing {
  readonly entities: readonly Resource[];
  readonly more: boolean;
}

/** The work item state of each test status; a test still running, or one whose integration broke, changes nothing. */
const states = {
  NEEDS_ATTENTION: 'open',
  OK: 'closed',
  DEACTIVATED: 'closed',
  NOT_APPLICABLE: 'closed',
} as const satisfies Record<string, FeedItem['state']>;

/**
 * Reads the work item state of a test.
 * @param test The test.
 * @returns open for a failing test, closed for one that passes or no longer applies, undefined for any other status.
 */
export function stateOf(test: Test): FeedItem['state'] | undefined {
  return Object.entries(states).find(([status]) => status === test.status)?.[1];
}

/**
 * Reads when a test last changed: its latest flip, else its last run.
 * @param test The test.
 * @returns The time in ISO form.
 */
export function changedAt(test: Test): string {
  return new Date(test.latestFlipDate ?? test.lastTestRunDate).toISOString();
}

/**
 * Lists the failing resources of a test for the body.
 * @param failing The failing resources, or undefined when they were not read.
 * @returns The lines.
 */
function resourcesOf(failing: Failing | undefined): string {
  if (failing === undefined) return 'Not read in this poll; see the test in Vanta.';
  const lines = failing.entities.map(({ displayName, responseType, place }) => {
    const where = place === undefined ? '' : ` in ${place.asset}`;
    const fixed = place?.fixedVersion === undefined ? '' : `, fixed in ${place.fixedVersion}`;
    return `- ${displayName} (${responseType})${where}${fixed}`;
  });
  return [...lines, ...(failing.more ? ['and more'] : [])].join('\n') || 'None listed.';
}

/**
 * Builds a section for each website a live check read among the failing resources, once a host, each fenced as data.
 * @param failing The failing resources, when they were read.
 * @returns The lines.
 */
function liveOf(failing: Failing | undefined): readonly string[] {
  const checks = (failing?.entities ?? []).flatMap(({ live }) =>
    live === undefined ? [] : [live],
  );
  const once = checks.filter(
    (live, index) => checks.findIndex(({ host }) => host === live.host) === index,
  );
  return once.flatMap(({ host, text }) => [
    `Live check of ${host}:`,
    fence(untrusted(text), 'live check'),
  ]);
}

/**
 * Tells whether a resource belongs to an internal repository: its name, or the asset it is in, is the repository, or starts with it and a character that cannot continue a repository name, as in acme/tools#12, case aside.
 * @param entity The failing resource.
 * @param repositories The internal repositories, as owner/name.
 * @returns True when it is internal.
 */
export function internal(
  { displayName, place }: Resource,
  repositories: readonly string[],
): boolean {
  const names = [displayName, place?.asset ?? ''].map((name) => name.trim().toLowerCase());
  return repositories.some((repository) => {
    const lowered = repository.toLowerCase();
    return names.some(
      (name) => name.startsWith(lowered) && !/[a-z0-9._-]/.test(name.charAt(lowered.length)),
    );
  });
}

/**
 * Names the findings of a failing test: the test with each failing resource's name without its tag or digest, which a newer record of the resource, such as an image's next push, shares, and the bare name of the asset it is in, so a decision about one image says nothing of another; none unless every failing resource was read.
 * @param test The test.
 * @param failing The resources failing it, when they were read.
 * @returns The finding keys, or undefined.
 */
function findingsOf(test: Test, failing: Failing | undefined): readonly string[] | undefined {
  if (failing === undefined || failing.more || failing.entities.length === 0) return undefined;
  return failing.entities.map(({ displayName, place }) =>
    [test.id, ...(place === undefined ? [] : [bareName(place.asset)]), bareName(displayName)].join(
      '|',
    ),
  );
}

/** What an item holds of its test: its state, its failing resources when they were read, how they route, the project whose part of the test it is, when the test was split, and its version, when it is not the test's last flip. */
interface Part {
  readonly state: FeedItem['state'];
  readonly failing: Failing | undefined;
  readonly placement: Placement;
  readonly project?: string | undefined;
  readonly version?: string | undefined;
}

/** How soon a test wants work from how close its remediation deadline is, in the engine's neutral words; any other status names none, so the card stays normal. */
const urgency: ReadonlyMap<string, Priority> = new Map([
  ['OVERDUE', 'urgent'],
  ['DUE_SOON', 'high'],
]);

/**
 * Builds the work item of a Vanta test, or of one project's part of it: its id names it, its remediation deadline sets how soon it wants work, its last flip versions it unless the part names a version, every text Vanta wrote is fenced as data, its failing resources become routing labels, a live check of a failing website follows them, and, when every one was read, its findings; a resource Vanta names a fixed version for says a fix exists.
 * @param test The test.
 * @param part What the item holds of it.
 * @returns The feed item.
 */
export function testItem(test: Test, part: Part): FeedItem {
  const { state, failing, project } = part;
  const remediation = test.remediationStatusInfo;
  const priority =
    remediation === null || remediation === undefined ? undefined : urgency.get(remediation.status);
  const due = remediation?.soonestRemediateByDate ?? 'none';
  const findings = findingsOf(test, failing);
  const body = [
    state === 'open'
      ? 'A Vanta test is failing.'
      : 'A Vanta test passes again or no longer applies.',
    `Status ${test.status}, remediation ${remediation?.status ?? 'unknown'}, remediate by ${due}.`,
    fence(untrusted(`${test.name}\n${test.description}`), 'vanta test'),
    fence(untrusted(test.failureDescription), 'vanta failure description'),
    fence(untrusted(test.remediationDescription), 'vanta remediation'),
    'Failing resources:',
    fence(untrusted(resourcesOf(failing)), 'vanta failing resources'),
    ...liveOf(failing),
  ];
  return {
    upstreamId: upstreamId.parse(project === undefined ? test.id : `${test.id}:${project}`),
    version: part.version ?? changedAt(test),
    author: { id: `${findingAuthor}vanta`, email: undefined },
    title: untrusted(
      `Vanta test failing: ${test.name}${project === undefined ? '' : ` (${project})`}`,
    ),
    body: untrusted(body.join('\n')),
    labels: ['compliance', ...labelsOf(part)],
    url: `https://app.vanta.com/tests/${encodeURIComponent(test.id)}`,
    state,
    ...(findings === undefined ? {} : { findings }),
    ...(fixedAny(failing) ? { fixable: true } : {}),
    ...(priority === undefined ? {} : { priority }),
  };
}

/**
 * Tells whether Vanta names a version that fixes a resource failing the test; a resource with none says nothing, since Vanta leaves the version out when it does not know one.
 * @param failing The resources failing the test, when read.
 * @returns True when one has a fixed version.
 */
function fixedAny(failing: Failing | undefined): boolean {
  return (failing?.entities ?? []).some((entity) => entity.place?.fixedVersion !== undefined);
}

/**
 * Builds an item's routing labels: the project whose part of the test it is, else the project of each failing resource, by the asset it is in or its own name; then the default project.
 * @param part What the item holds of its test.
 * @returns The labels.
 */
function labelsOf({ failing, placement, project }: Part): readonly string[] {
  const places = (failing?.entities ?? []).map(
    (entity) => entity.place?.asset ?? entity.displayName,
  );
  if (project === undefined) return placeLabels(places, placement);
  return [`${projectLabel}${project}`, ...placeLabels([], placement)];
}

/**
 * The project a resource is in, when Vanta says which asset it is in.
 * @param resource The resource.
 * @param placement The map of places to projects.
 * @returns The project, or undefined for a resource with no place.
 */
export function projectIn(
  resource: Pick<Resource, 'place'>,
  placement: Placement,
): string | undefined {
  return resource.place === undefined
    ? undefined
    : placedProject(resource.place.asset, placement.places);
}

/** One open item's part of a failing test: its resources, and its project when the test was split. */
export interface OpenPart {
  readonly failing: Failing;
  readonly project?: string;
}

/**
 * Splits a failing test into the parts its items hold: one per project its resources are in, with that project's resources only, and one more, with no project, for the resources with no place, so a resource Vanta cannot place is listed once and routes by its name instead of being copied into every project's item; one, with no project, when no resource has a place.
 * shortcut: a test splits by the names its assets label, so two aliases of one project, or an asset that names no project, make items of their own; map such assets in `assets`, until the feeder can see the workspace's projects.
 * @param test The test.
 * @param failing The resources failing it.
 * @param placement The map of resources to projects and the default project.
 * @returns The parts.
 */
export function openParts(test: Test, failing: Failing, placement: Placement): readonly OpenPart[] {
  const projects = new Set(
    failing.entities.flatMap((entity) => projectIn(entity, placement) ?? []),
  );
  if (projects.size === 0 || test.id.includes(':')) return [{ failing }];
  const partOf = (project: string | undefined): Failing => ({
    entities: failing.entities.filter((entity) => projectIn(entity, placement) === project),
    more: failing.more,
  });
  const placed = [...projects].map((project) => ({ project, failing: partOf(project) }));
  const unplaced = partOf(undefined);
  return unplaced.entities.length === 0 ? placed : [...placed, { failing: unplaced }];
}
