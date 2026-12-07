import { describe, expect, test } from 'bun:test';
import { err, ok, type OpenPull, type ProviderError } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { patchLines } from '../../src/card/landed';
import { cardToPr } from '../../src/card/workflow';
import { Seen, type ChangedLines } from '../../src/shared/state';
import { drive, ports, run, unexpected, world, type World } from '../shared/world';

/** A team member's card about a job's failing query, as a log feeder files it. */
const fault = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'Job logs SQL compilation error: invalid identifier TOTAL_SPEND as an error',
    body: "000904 (42000): SQL compilation error: error line 1 at position 7 invalid identifier 'TOTAL_SPEND'",
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The patch of a package upgrade in a requirements file, as the run makes it. */
const upgrade = [
  '@@ -3,5 +3,5 @@',
  ' numpy==2.1.0',
  ' pillow==11.0.0',
  '-av==19.0.2',
  '+av==19.0.3',
  ' requests==2.32.3',
  ' urllib3==2.2.3',
].join('\n');

/** The same line moved to another version, as an open pull request of an ended run makes it. */
const otherVersion = upgrade.replace('+av==19.0.3', '+av>19.0.2');

/** The open pull request of a run that ended, still open on the forge. */
const stranded = 'https://example.com/octo/example/pull/610';

/** A rate limit the forge answers with. */
const limited: ProviderError = {
  ...unexpected,
  code: 'error_github_rate_limited',
  kind: 'rate_limited',
  retry: 'temporary',
};

/**
 * An open pull request as the forge lists it.
 * @param repository The repository it goes into.
 * @param number Its number.
 * @param head The branch it comes from.
 * @param fields Its title, description and files, when they differ.
 * @returns The pull request.
 */
function openPull(
  repository: string,
  number: number,
  head: string,
  fields: Partial<Pick<OpenPull, 'title' | 'body' | 'paths'>> = {},
): OpenPull {
  return {
    number,
    url: `https://example.com/${repository}/pull/${number}`,
    title: 'Upgrade PyAV to its newest release to clear two security advisories',
    head,
    body: 'Moves av past 19.0.2.',
    paths: ['worker/requirements.txt'],
    ...fields,
  };
}

/**
 * Builds the workflow over a world's fakes, its change being the requirements upgrade.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World): Workflow {
  const own: ChangedLines[] = [patchLines({ path: 'worker/requirements.txt', patch: upgrade })];
  const changed = ['worker/requirements.txt'];
  state.tree = { ...state.tree, recorded: changed, changed, hunks: own };
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * The comment the run's card got when the run ended.
 * @param state The world.
 * @returns The comment.
 */
function endedComment(state: World): unknown {
  return state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
}

describe('what triage and the planner read of the open pull requests', () => {
  /**
   * A world whose workspace has another project working on octo/workers, where Edgar opened a pull request that already handles the card's fault, beside one a person opened there.
   * @returns The world.
   */
  function workspace(): World {
    const state = world();
    const workers = 'octo/workers';
    state.project = {
      ...state.project,
      neighbours: [{ project: 'workers', repository: workers, repositories: [workers] }],
    };
    state.openLists.set(
      workers,
      ok({
        pulls: [
          openPull(workers, 624, 'edgar/0b1c', {
            title: "Log warehouse refusals of a job's own SQL as warnings, not errors",
            body: "Adds COMPILE_REFUSALS = ('SQL compilation error', ...) with a test of 000904 (42000): SQL compilation error ... invalid identifier",
            paths: ['worker/app/logging.py', 'worker/tests/test_logging.py'],
          }),
          openPull(workers, 630, 'feature/dashboards', { title: 'Redesign the dashboards' }),
        ],
        complete: true,
      }),
    );
    state.openLists.set(
      'octo/example',
      ok({ pulls: [openPull('octo/example', 41, 'feature/retry')], complete: true }),
    );
    return state;
  }

  test("sees Edgar's open pull request in another repository of the workspace that already handles the same fault, and is told never to start a second change", async () => {
    const state = workspace();
    await drive(flow(state), state, fault);
    const seen = Seen.parse(state.stored.get('stage-triage'));
    expect(seen.open.map((pull) => pull.url)).toEqual([
      'https://example.com/octo/example/pull/41',
      'https://example.com/octo/workers/pull/624',
    ]);
    expect(seen.open[1]).toMatchObject({ repository: 'octo/workers', byEdgar: true });
    const triage = state.prompts.find((entry) => entry.includes('This card was assigned to Edgar'));
    expect(triage).toContain('https://example.com/octo/workers/pull/624');
    expect(triage).toContain('SQL compilation error ... invalid identifier');
    expect(triage).toContain('never start a second change');
    const plan = state.prompts.find((entry) => entry.includes('Plan the change.'));
    expect(plan).toContain('https://example.com/octo/workers/pull/624');
  });

  test("lists every open pull request of the run's own repository, whoever opened it, but none of its card's own runs, and only Edgar's elsewhere", async () => {
    const state = workspace();
    state.family = ['https://example.com/octo/example/pull/41'];
    await drive(flow(state), state, fault);
    const seen = Seen.parse(state.stored.get('stage-triage'));
    expect(seen.open.map((pull) => pull.url)).toEqual([
      'https://example.com/octo/workers/pull/624',
    ]);
    expect(state.openReads.every((read) => read.background)).toBe(true);
  });

  test('a repository the forge cannot list, or a list the forge cut, is noted on the run log, and triage goes on', async () => {
    const state = workspace();
    state.openLists.set('octo/workers', err(limited));
    state.openLists.set(
      'octo/example',
      ok({ pulls: [openPull('octo/example', 41, 'feature/retry')], complete: false }),
    );
    const driven = await drive(flow(state), state, fault);
    expect(driven.failure).toBeUndefined();
    expect(Seen.parse(state.stored.get('stage-triage')).open).toHaveLength(1);
    expect(state.log).toContain('unchecked:error_github_rate_limited');
    expect(state.log).toContain('unchecked:error_open_unread');
  });

  test('a replay reads none', async () => {
    const state = workspace();
    state.replay = true;
    await drive(flow(state), state, fault);
    expect(state.openReads.filter((read) => read.repository === 'octo/workers')).toEqual([]);
  });
});

describe('the check against the open pull requests of the run repository', () => {
  /**
   * A world whose repository holds an open pull request, from a run that ended, that changes the run's requirements line with the given patch; no open run claims it.
   * @param patch The open pull request's patch.
   * @returns The world.
   */
  function stray(patch: string): World {
    const state = world();
    state.openLists.set(
      'octo/example',
      ok({ pulls: [openPull('octo/example', 610, 'edgar/ended-run')], complete: true }),
    );
    state.patches.set(610, [{ path: 'worker/requirements.txt', patch }]);
    return state;
  }

  test('waits silently before any review for an open pull request of an ended run that changes the same line differently, and goes on once it closed', async () => {
    const state = stray(otherVersion);
    state.effects['early-wait'] = [
      (now) => {
        now.openLists.set('octo/example', ok({ pulls: [], complete: true }));
      },
    ];
    const driven = await drive(flow(state), state, fault);
    expect(driven.cancelled).toBeUndefined();
    const wait = driven.reached.indexOf('early-wait');
    expect(driven.reached.slice(wait - 3, wait + 1)).toEqual([
      'checked',
      'early-landed',
      'early-overlap',
      'early-wait',
    ]);
    expect(driven.reached.filter((step) => step === 'review')).toHaveLength(1);
    expect(state.drafts).toHaveLength(1);
  });

  test('ends a run whose very change an open pull request already makes as covered before any review, pushing nothing and naming it', async () => {
    const state = stray(upgrade);
    const driven = await drive(flow(state), state, fault);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-4)).toEqual(['checked', 'early-landed', 'early-overlap', 'ended']);
    expect(endedComment(state)).toContain(stranded);
    expect(state.drafts).toEqual([]);
  });

  test('an open pull request on other lines of the same file, and one of the card own runs, never hold the run', async () => {
    const state = stray(upgrade);
    state.family = [stranded];
    const apart =
      '@@ -40,3 +40,3 @@\n flask==3.0.3\n-gunicorn==22.0.0\n+gunicorn==23.0.0\n jinja2==3.1.4';
    state.openLists.set(
      'octo/example',
      ok({
        pulls: [
          openPull('octo/example', 610, 'edgar/ended-run'),
          openPull('octo/example', 611, 'feature/gunicorn'),
        ],
        complete: true,
      }),
    );
    state.patches.set(611, [{ path: 'worker/requirements.txt', patch: apart }]);
    const driven = await drive(flow(state), state, fault);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).not.toContain('early-wait');
    expect(state.drafts).toHaveLength(1);
  });

  test('a forge that cannot list the open pull requests is noted and never covers or fails the run', async () => {
    const state = world();
    state.openLists.set('octo/example', err(limited));
    const driven = await drive(flow(state), state, fault);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(state.log).toContain('unchecked:error_github_rate_limited');
    expect(state.drafts).toHaveLength(1);
  });
});
