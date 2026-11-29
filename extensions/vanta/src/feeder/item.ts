import {
  bareName,
  fence,
  findingAuthor,
  placeLabels,
  untrusted,
  upstreamId,
  type FeedItem,
  type Placement,
} from '@edgar/core';
import { z } from 'zod';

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

/** The resources failing one test, as far as one page of them goes. */
export interface Failing {
  readonly entities: readonly Entity[];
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
  const lines = failing.entities.map(
    (entity) => `- ${entity.displayName} (${entity.responseType})`,
  );
  return [...lines, ...(failing.more ? ['and more'] : [])].join('\n') || 'None listed.';
}

/**
 * Tells whether a resource belongs to an internal repository: its name is the repository, or starts with it and a character that cannot continue a repository name, as in acme/tools#12, case aside.
 * @param entity The failing resource.
 * @param repositories The internal repositories, as owner/name.
 * @returns True when it is internal.
 */
export function internal(entity: Entity, repositories: readonly string[]): boolean {
  const name = entity.displayName.trim().toLowerCase();
  return repositories.some((repository) => {
    const lowered = repository.toLowerCase();
    return name.startsWith(lowered) && !/[a-z0-9._-]/.test(name.charAt(lowered.length));
  });
}

/**
 * Names the findings of a failing test: the test with each failing resource's name without its tag or digest, which a newer record of the resource, such as an image's next push, shares; none unless every failing resource was read.
 * @param test The test.
 * @param failing The resources failing it, when they were read.
 * @returns The finding keys, or undefined.
 */
function findingsOf(test: Test, failing: Failing | undefined): readonly string[] | undefined {
  if (failing === undefined || failing.more || failing.entities.length === 0) return undefined;
  return failing.entities.map((entity) => `${test.id}|${bareName(entity.displayName)}`);
}

/**
 * Builds the work item of a Vanta test: its id names it, its last flip versions it, every text Vanta wrote is fenced as data, its failing resources become routing labels, and, when every one was read, its findings.
 * @param test The test.
 * @param state open while it fails, closed once it passes.
 * @param failing The resources failing it, when they were read.
 * @param placement The map of resources to projects and the default project.
 * @returns The feed item.
 */
export function testItem(
  test: Test,
  state: FeedItem['state'],
  failing: Failing | undefined,
  placement: Placement,
): FeedItem {
  const remediation = test.remediationStatusInfo;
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
  ];
  return {
    upstreamId: upstreamId.parse(test.id),
    version: changedAt(test),
    author: { id: `${findingAuthor}vanta`, email: undefined },
    title: untrusted(`Vanta test failing: ${test.name}`),
    body: untrusted(body.join('\n')),
    labels: [
      'compliance',
      ...placeLabels(
        (failing?.entities ?? []).map((entity) => entity.displayName),
        placement,
      ),
    ],
    url: `https://app.vanta.com/tests/${encodeURIComponent(test.id)}`,
    state,
    ...(findings === undefined ? {} : { findings }),
  };
}
