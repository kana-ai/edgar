import { describe, expect, test } from 'bun:test';
import {
  err,
  ok,
  type FleetRelease,
  type Forge,
  type ProviderError,
  type ReleasePlacement,
  type Releases,
} from '@edgar/core';
import { DeployHeard, judged, type DeployOptions, type DeployWatch } from '../../src/feeds/deploys';

const fix = '6dcb09b5b57875f334f61aebed695e2e4193db5e';

const built = 'aa218f56b14c9653891f9e74264a383fa43fefbd';

const older = '9fceb02d0ae598e95dc970b74767f19372d61af8';

const unavailable: ProviderError = {
  code: 'error_test_unavailable',
  kind: 'unavailable',
  message: 'the provider did not answer',
  fix: 'try again',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'test',
  operation: 'releases.running',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

const watch: DeployWatch = {
  releases: 'ledger',
  service: 'api',
  environment: 'production',
  forge: 'github',
  repository: 'octo/example',
  commit: fix,
  deadline: '2026-12-10T00:00:00.000Z',
};

/**
 * Names one fleet running a commit.
 * @param fleet The fleet.
 * @param commit The commit it runs.
 * @returns The fleet's release.
 */
function fleet(fleet: string, commit: string): FleetRelease {
  return { fleet, commit, deployedAt: '2026-11-30T10:00:00Z' };
}

/**
 * Builds the options of a pass over fakes that count their calls.
 * @param placement What the release provider answers, or a failure.
 * @param holding The builds that hold the fix.
 * @param now The time of the pass.
 * @param compares Whether the forge can compare commits.
 * @returns The options and the calls made.
 */
function optionsOf(
  placement: ReleasePlacement | 'fails',
  holding: readonly string[] = [built],
  now: string = '2026-12-01T00:00:00Z',
  compares: boolean = true,
) {
  const calls = { running: 0, contains: [] as string[] };
  const releases: Releases = {
    running: async () => {
      calls.running += 1;
      return placement === 'fails' ? err(unavailable) : ok(placement);
    },
  };
  const never = async () => err(unavailable);
  const contains: Forge['contains'] = async (_repository, _ancestor, commit) => {
    calls.contains.push(commit);
    return ok(holding.includes(commit));
  };
  const forge: Forge = {
    ...(compares ? { contains } : {}),
    head: never,
    branch: never,
    commit: never,
    pull: never,
    findPull: never,
    openDraft: never,
    checks: never,
    rerun: never,
    ready: never,
  };
  const options: DeployOptions = {
    releases: new Map([['ledger', releases]]),
    forges: new Map([['github', forge]]),
    release: 'test',
    signal: new AbortController().signal,
    limit: 50,
    now: () => new Date(now),
    held: new Map(),
  };
  return { options, calls };
}

describe('DeployHeard', () => {
  test('refuses a live answer that names no fleet', () => {
    expect(
      DeployHeard.safeParse({ outcome: 'live', environment: 'production', fleets: [] }).success,
    ).toBe(false);
  });

  test('takes a fleet that runs a build named by the short id its deployer recorded', () => {
    const heardOn = (commit: string) =>
      DeployHeard.safeParse({
        outcome: 'live',
        environment: 'production',
        fleets: [{ fleet: 'east', commit, deployedAt: '2026-11-30T10:00:00Z' }],
      }).success;
    expect(heardOn(built.slice(0, 7))).toBe(true);
    expect(heardOn(built)).toBe(true);
    expect([built.slice(0, 6), `${built}a`, built.slice(0, 7).toUpperCase()].map(heardOn)).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('judged', () => {
  test('is live once every fleet runs a build that holds the fix', async () => {
    const fleets = [fleet('east', built), fleet('west', built)];
    const { options } = optionsOf({ kind: 'placed', fleets });
    expect(await judged(watch, options, new Map())).toEqual({ kind: 'live', fleets });
  });

  test('changes nothing while one fleet still runs a build without the fix', async () => {
    const { options } = optionsOf({
      kind: 'placed',
      fleets: [fleet('east', built), fleet('west', older)],
    });
    expect(await judged(watch, options, new Map())).toEqual({ kind: 'waiting' });
  });

  test.each([
    ['absent', { kind: 'absent' }],
    ['empty', { kind: 'empty' }],
    ['placed on no fleet', { kind: 'placed', fleets: [] }],
  ] as const)('reads a placement %s as not deployed', async (_name, placement) => {
    const { options } = optionsOf(placement);
    expect(await judged(watch, options, new Map())).toEqual({ kind: 'waiting' });
  });

  test('is overdue once the deadline passed and the fix still does not run', async () => {
    const { options } = optionsOf({ kind: 'absent' }, [built], '2026-12-10T00:00:00Z');
    expect(await judged(watch, options, new Map())).toEqual({ kind: 'overdue' });
  });

  test('asks the provider once per service and environment in a pass, and the forge once per build', async () => {
    const { options, calls } = optionsOf({ kind: 'placed', fleets: [fleet('east', older)] });
    const placements = new Map();
    await judged(watch, options, placements);
    await judged({ ...watch, deadline: '2026-12-11T00:00:00.000Z' }, options, placements);
    await judged(watch, options, new Map());
    expect(calls.running).toBe(2);
    expect(calls.contains).toEqual([older]);
  });

  test("fails when the provider cannot tell, with the provider's code, until the deadline passes", async () => {
    expect(await judged(watch, optionsOf('fails').options, new Map())).toEqual({
      kind: 'failed',
      stage: 'placement',
      code: 'error_test_unavailable',
      retry: 'temporary',
      operation: 'releases.running',
    });
    const late = optionsOf('fails', [built], '2026-12-10T00:00:01Z').options;
    expect(await judged(watch, late, new Map())).toEqual({ kind: 'overdue' });
  });

  test('names the stage it fails at for a releases or forge mount it does not have, and for a forge that cannot compare', async () => {
    const { options } = optionsOf({ kind: 'placed', fleets: [fleet('east', built)] });
    expect(await judged({ ...watch, releases: 'other' }, options, new Map())).toEqual({
      kind: 'failed',
      stage: 'releases_unmounted',
    });
    expect(await judged({ ...watch, forge: 'other' }, options, new Map())).toEqual({
      kind: 'failed',
      stage: 'forge_unmounted',
    });
    const blind = optionsOf(
      { kind: 'placed', fleets: [fleet('east', built)] },
      [built],
      undefined,
      false,
    );
    expect(await judged(watch, blind.options, new Map())).toEqual({
      kind: 'failed',
      stage: 'contains',
    });
  });
});
