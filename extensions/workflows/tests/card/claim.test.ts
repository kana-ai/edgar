import { describe, expect, test } from 'bun:test';
import type { Workflow } from '@edgar/engine';
import { bounded, overlapping } from '../../src/card/claim';
import { cardToPr } from '../../src/card/workflow';
import type { ClaimedChange } from '../../src/shared/ports';
import { changedFilesLimit, changedRangesLimit, Vetted } from '../../src/shared/state';
import { drive, moves, ports, run, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'Upgrade minimatch past the advisory',
    body: 'The scanner flags minimatch 3.0.4.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The lines of package.json and yarn.lock an upgrade of one package replaces. */
const minimatch = [
  { path: 'package.json', ranges: [{ start: 42, count: 1, added: '1a1a1a1a1a1a1a1a' }] },
  { path: 'yarn.lock', ranges: [{ start: 1201, count: 4, added: '2b2b2b2b2b2b2b2b' }] },
];

/** An upgrade of the same package to another version: the same lines, other content. */
const otherMinimatch = [
  { path: 'package.json', ranges: [{ start: 42, count: 1, added: '9e9e9e9e9e9e9e9e' }] },
  { path: 'yarn.lock', ranges: [{ start: 1201, count: 4, added: '8f8f8f8f8f8f8f8f' }] },
];

/** The lines an upgrade of another package replaces in the same two files. */
const semver = [
  { path: 'package.json', ranges: [{ start: 47, count: 1, added: '3c3c3c3c3c3c3c3c' }] },
  { path: 'yarn.lock', ranges: [{ start: 1810, count: 4, added: '4d4d4d4d4d4d4d4d' }] },
];

/**
 * A change that inserts lines after one line of package.json, such as a new entry at the end of a list.
 * @param added The hash of the lines it inserts.
 * @returns The changed lines.
 */
function appended(added: string): ClaimedChange['hunks'] {
  return [{ path: 'package.json', ranges: [{ start: 51, count: 0, added }] }];
}

/** The hashes of two different inserted lines. */
const tarLine = '5e5e5e5e5e5e5e5e';
const zlibLine = '6f6f6f6f6f6f6f6f';

/** The pull request of the run that claimed its branch first. */
const otherPull = 'https://example.com/octo/example/pull/3';

/**
 * A run that claimed its branch first, with the lines it changes.
 * @param hunks The lines it changes.
 * @returns The claimed change.
 */
function claimant(hunks: ClaimedChange['hunks']): ClaimedChange {
  return { title: 'Bump minimatch to 3.1.2', pull: otherPull, hunks };
}

/**
 * Builds the workflow over a world's fakes, its change being the given lines.
 * @param state The world.
 * @param hunks The lines this run changes.
 * @returns The workflow.
 */
function flow(state: World, hunks: ClaimedChange['hunks']): Workflow {
  state.tree = {
    ...state.tree,
    recorded: ['package.json', 'yarn.lock'],
    changed: ['package.json', 'yarn.lock'],
    hunks,
  };
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

describe('overlapping', () => {
  test('two packages upgraded in one package.json and one yarn.lock change different lines', () => {
    expect(overlapping(minimatch, semver)).toBe(false);
  });

  test('two upgrades of the same package change the same lines', () => {
    expect(overlapping(minimatch, minimatch)).toBe(true);
  });

  test('a line inserted inside a changed range overlaps it, and one inserted after the line before it does not', () => {
    const range = [{ path: 'yarn.lock', ranges: [{ start: 10, count: 3, added: tarLine }] }];
    const inserted = (line: number) => [
      { path: 'yarn.lock', ranges: [{ start: line, count: 0, added: zlibLine }] },
    ];
    expect(overlapping(range, inserted(10))).toBe(true);
    expect(overlapping(inserted(12), range)).toBe(true);
    expect(overlapping(range, inserted(9))).toBe(false);
    expect(overlapping(range, inserted(13))).toBe(false);
  });

  test('two insertions after the same line overlap only when they insert the same lines', () => {
    expect(overlapping(appended(tarLine), appended(zlibLine))).toBe(false);
    expect(overlapping(appended(tarLine), appended(tarLine))).toBe(true);
  });

  test('the same lines of another file never overlap, and a file kept whole overlaps any change to it', () => {
    const other = [{ path: 'README.md', ranges: [{ start: 42, count: 1, added: tarLine }] }];
    expect(overlapping(minimatch, other)).toBe(false);
    expect(overlapping([{ path: 'yarn.lock', ranges: [] }], semver)).toBe(true);
  });
});

describe('bounded', () => {
  test('keeps every range of a big lockfile bump of 200 ranges', () => {
    const ranges = Array.from({ length: 200 }, (_, index) => ({
      start: index * 10 + 1,
      count: 4,
      added: tarLine,
    }));
    expect(bounded([{ path: 'yarn.lock', ranges }])).toEqual([{ path: 'yarn.lock', ranges }]);
  });

  test('keeps a file with too many ranges whole, and the first files up to the limit', () => {
    const many = Array.from({ length: changedRangesLimit + 1 }, (_, index) => ({
      start: index * 10 + 1,
      count: 1,
      added: tarLine,
    }));
    expect(bounded([{ path: 'yarn.lock', ranges: many }])).toEqual([
      { path: 'yarn.lock', ranges: [] },
    ]);
    const files = Array.from({ length: changedFilesLimit + 5 }, (_, index) => ({
      path: `src/${index}.ts`,
      ranges: [{ start: 1, count: 1, added: tarLine }],
    }));
    expect(bounded(files).map((file) => file.path)).toEqual(
      files.slice(0, changedFilesLimit).map((file) => file.path),
    );
  });
});

describe('the claim before the branch', () => {
  test('pushes a change whose lines another claimed run does not change, and claims the branch', async () => {
    const state = world();
    state.claims = [claimant(semver)];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(state.log).toContain('forge:branch');
    expect(state.drafts).toHaveLength(1);
    const branched = Vetted.parse(state.stored.get('branch'));
    expect(branched.claimed).toBe(true);
    expect(branched.rounds.at(-1)?.hunks).toEqual(minimatch);
  });

  test('ends a change of the same lines another run claimed first as covered, pushing nothing and naming that run on the card', async () => {
    const state = world();
    state.claims = [claimant(minimatch)];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-2)).toEqual(['claim', 'ended']);
    expect(state.log).not.toContain('forge:branch');
    expect(state.drafts).toEqual([]);
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`);
    expect(ended?.desired).toContain(otherPull);
    expect(ended?.desired).toContain('Bump minimatch to 3.1.2');
    expect(state.notified).toEqual([]);
    expect(moves(state).at(-1)).toBe('done');
  });

  test('pushes a change that inserts other lines at the same spot another claimed run inserts at', async () => {
    const state = world();
    state.claims = [claimant(appended(tarLine))];
    const driven = await drive(flow(state, appended(zlibLine)), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(state.log).toContain('forge:branch');
    expect(state.drafts).toHaveLength(1);
  });

  test('ends a change that inserts the very lines another claimed run inserts at the same spot as covered', async () => {
    const state = world();
    state.claims = [claimant(appended(tarLine))];
    const driven = await drive(flow(state, appended(tarLine)), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(state.log).not.toContain('forge:branch');
  });

  test('never ends a run that already claimed its branch', async () => {
    const state = world();
    const workflow = flow(state, minimatch);
    await drive(workflow, state, team);
    const claimed = Vetted.parse(state.stored.get('branch'));
    const again = world();
    again.claims = [claimant(minimatch)];
    const driven = await drive(flow(again, minimatch), again, claimed, 'claim');
    expect(driven.cancelled).toBeUndefined();
    expect(again.log).toContain('forge:branch');
  });

  test('waits silently for another open run that changes the same lines differently, and goes on once it is gone', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['overlap-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    const waited = driven.reached.indexOf('overlap-wait');
    expect(driven.reached.slice(waited - 2, waited + 5)).toEqual([
      'landed',
      'claim',
      'overlap-wait',
      'overlap-again',
      'landed',
      'claim',
      'branch',
    ]);
    expect(state.notified.map((entry) => entry.key)).toEqual(['pulls_ready']);
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]?.body).not.toContain(otherPull);
  });

  test('goes on after waiting 3 days for a run that still changes the same lines differently, naming its pull request', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['overlap-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 3 * 24 * 3600 * 1000);
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'overlap-wait')).toHaveLength(1);
    expect(state.drafts[0]?.body).toContain(otherPull);
  });
});
