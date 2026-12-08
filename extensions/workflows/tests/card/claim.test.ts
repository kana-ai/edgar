import { describe, expect, test } from 'bun:test';
import type { Workflow } from '@edgar/engine';
import { bounded, likeness } from '../../src/card/claim';
import { cardToPr } from '../../src/card/workflow';
import type { ClaimedChange } from '../../src/shared/ports';
import { changedFilesLimit, changedRangesLimit, Reviewable, Vetted } from '../../src/shared/state';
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

/**
 * Puts other runs' claims in place once the run's first review starts, after the check before review, so only the check before the claim meets them.
 * @param state The world.
 * @param claims The other runs' claims.
 */
function claimedDuringReview(state: World, claims: ClaimedChange[]): void {
  state.effects['review'] = [
    (now) => {
      now.claims = claims;
    },
  ];
}

/**
 * Moves every range of a change down by some lines, as a commit above it does.
 * @param hunks The change.
 * @param lines How many lines.
 * @returns The moved change.
 */
function shifted(hunks: ClaimedChange['hunks'], lines: number): ClaimedChange['hunks'] {
  return hunks.map(({ path, ranges }) => ({
    path,
    ranges: ranges.map((range) => ({ ...range, start: range.start + lines })),
  }));
}

/** A yarn resolution of a transitive package with its patch file: an entry added to the resolutions block, lockfile entries rewritten, and a new patch file. */
const resolution = [
  { path: 'package.json', ranges: [{ start: 61, count: 0, added: '7a7a7a7a7a7a7a7a' }] },
  { path: 'yarn.lock', ranges: [{ start: 2140, count: 6, added: '7b7b7b7b7b7b7b7b' }] },
  {
    path: '.yarn/patches/acme-transitive.patch',
    ranges: [{ start: 0, count: 0, added: '7c7c7c7c7c7c7c7c' }],
  },
];

/** Eight other packages upgraded in the same two files, one of them on the line right before the resolutions entry and another on the lockfile entry right after the rewritten one. */
const eightUpgrades = [
  {
    path: 'package.json',
    ranges: [
      { start: 12, count: 4, added: '8a8a8a8a8a8a8a8a' },
      { start: 20, count: 4, added: '8b8b8b8b8b8b8b8b' },
      { start: 61, count: 1, added: '8c8c8c8c8c8c8c8c' },
    ],
  },
  {
    path: 'yarn.lock',
    ranges: [
      { start: 300, count: 30, added: '8d8d8d8d8d8d8d8d' },
      { start: 2146, count: 5, added: '8e8e8e8e8e8e8e8e' },
    ],
  },
];

describe('likeness', () => {
  test('two packages upgraded in one package.json and one yarn.lock are apart', () => {
    expect(likeness(minimatch, semver)).toBe('apart');
  });

  test('the very same change is the same, also when a commit above it moved its lines', () => {
    expect(likeness(minimatch, minimatch)).toBe('same');
    expect(likeness(minimatch, shifted(minimatch, 5))).toBe('same');
  });

  test('other added lines on the same lines are different, never the same, wherever they sit', () => {
    expect(likeness(minimatch, otherMinimatch)).toBe('different');
    expect(likeness(minimatch, shifted(otherMinimatch, 5))).toBe('apart');
  });

  test('a range with no name, of only blank, brace or punctuation lines, is never the same', () => {
    const braces = [{ path: 'yarn.lock', ranges: [{ start: 10, count: 3, added: '' }] }];
    expect(likeness(braces, braces)).toBe('different');
    expect(likeness(braces, shifted(braces, 5))).toBe('apart');
  });

  test('ranges each found in the other change but moved by different offsets are never the same', () => {
    const uneven = [
      { path: 'package.json', ranges: [{ start: 47, count: 1, added: '1a1a1a1a1a1a1a1a' }] },
      { path: 'yarn.lock', ranges: [{ start: 1211, count: 4, added: '2b2b2b2b2b2b2b2b' }] },
    ];
    expect(likeness(minimatch, uneven)).toBe('same');
    const twoRanges = [
      {
        path: 'yarn.lock',
        ranges: [
          { start: 100, count: 1, added: '1a1a1a1a1a1a1a1a' },
          { start: 200, count: 1, added: '2b2b2b2b2b2b2b2b' },
        ],
      },
    ];
    const skewed = [
      {
        path: 'yarn.lock',
        ranges: [
          { start: 105, count: 1, added: '1a1a1a1a1a1a1a1a' },
          { start: 210, count: 1, added: '2b2b2b2b2b2b2b2b' },
        ],
      },
    ];
    expect(likeness(twoRanges, shifted(twoRanges, 5))).toBe('same');
    expect(likeness(twoRanges, skewed)).not.toBe('same');
  });

  test('a run whose new file the other change never has is never held', () => {
    const withTest = [...minimatch, { path: 'tests/minimatch.test.ts', ranges: [] }];
    expect(likeness(withTest, minimatch)).toBe('different');
  });

  test('a change that misses one of the files the run changes is never the same', () => {
    expect(likeness(minimatch, minimatch.slice(0, 1))).toBe('different');
  });

  test('a line inserted inside or right next to a changed range is different, and one further off is apart', () => {
    const range = [{ path: 'yarn.lock', ranges: [{ start: 10, count: 3, added: tarLine }] }];
    const inserted = (line: number) => [
      { path: 'yarn.lock', ranges: [{ start: line, count: 0, added: zlibLine }] },
    ];
    expect(likeness(range, inserted(10))).toBe('different');
    expect(likeness(inserted(13), range)).toBe('different');
    expect(likeness(range, inserted(8))).toBe('apart');
    expect(likeness(range, inserted(14))).toBe('apart');
  });

  test('two different insertions at one spot are different, and the same insertion is the same', () => {
    expect(likeness(appended(tarLine), appended(zlibLine))).toBe('different');
    expect(likeness(appended(tarLine), appended(tarLine))).toBe('same');
  });

  test('a resolution with its patch beside eight other upgrades in the neighbouring lines is different, never the same', () => {
    expect(likeness(resolution, eightUpgrades)).toBe('different');
  });

  test('the same lines of another file are apart, and a file kept whole is unknown, never the same', () => {
    const other = [{ path: 'README.md', ranges: [{ start: 42, count: 1, added: tarLine }] }];
    expect(likeness(minimatch, other)).toBe('apart');
    expect(likeness([{ path: 'yarn.lock', ranges: [] }], semver)).toBe('unknown');
    expect(likeness(minimatch, [{ path: 'yarn.lock', ranges: [] }])).toBe('unknown');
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

  test('follows a change of the same lines another run claimed first before any review: says so once on the card, keeps it in review while that pull request is open, and makes the change itself once that run is gone', async () => {
    const state = world();
    state.claims = [claimant(minimatch)];
    state.effects['early-wait'] = [
      (now) => {
        expect(now.log).not.toContain('agent:review');
      },
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'early-wait')).toHaveLength(2);
    const said = state.owed.filter((write) => write.slot === `comment:covered:${run}`);
    expect(said).toHaveLength(1);
    expect(said[0]?.desired).toContain(otherPull);
    expect(said[0]?.desired).toContain('Bump minimatch to 3.1.2');
    const followed = moves(state);
    expect(followed.indexOf('review')).toBeLessThan(followed.indexOf('working'));
    expect(followed.filter((stage) => stage === 'review').length).toBeGreaterThan(0);
    expect(state.drafts).toHaveLength(1);
  });

  test("names the covering run by the card filed for it, never by its finding's own link", async () => {
    const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };
    const named = '"Bump minimatch to 3.1.2" (ABC-123, https://tracker.example.com/issue/ABC-123)';
    const gone = (now: World): void => {
      now.claims = [];
    };
    const state = world();
    state.claims = [{ ...claimant(minimatch), ...filed }];
    state.effects['early-wait'] = [gone];
    await drive(flow(state, minimatch), state, team);
    const early = state.owed.find((write) => write.slot === `comment:covered:${run}`);
    expect(early?.desired).toContain(named);
    const late = world();
    claimedDuringReview(late, [{ ...claimant(minimatch), ...filed }]);
    late.effects['overlap-wait'] = [gone];
    expect((await drive(flow(late, minimatch), late, team)).reached).toContain('overlap-wait');
    const ended = late.owed.find((write) => write.slot === `comment:covered:${run}`);
    expect(ended?.desired).toContain(named);
  });

  test('follows a change of the same lines another run claimed during the review loop at the claim, pushing nothing while it is open, and moves the card back to working when that run ends with no change', async () => {
    const state = world();
    claimedDuringReview(state, [claimant(minimatch)]);
    state.effects['overlap-wait'] = [
      (now) => {
        expect(now.log).not.toContain('forge:branch');
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    const waited = driven.reached.indexOf('overlap-wait');
    expect(driven.reached.slice(waited - 2, waited + 1)).toEqual([
      'landed',
      'claim',
      'overlap-wait',
    ]);
    expect(state.stored.get('overlap-wait')).toMatchObject({
      covering: { title: 'Bump minimatch to 3.1.2', pull: otherPull },
      holding: { by: [{ title: 'Bump minimatch to 3.1.2', link: otherPull, why: 'covers' }] },
    });
    const followed = moves(state);
    expect(followed.lastIndexOf('working')).toBeGreaterThan(followed.indexOf('review'));
    expect(state.log).toContain('forge:branch');
    expect(state.drafts).toHaveLength(1);
  });

  test('waits before any review for another claimed run that changes the same lines differently, then reviews once it is gone', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    const waited = driven.reached.indexOf('early-wait');
    expect(driven.reached.slice(waited - 2, waited + 5)).toEqual([
      'early-landed',
      'early-overlap',
      'early-wait',
      'early-again',
      'early-landed',
      'early-overlap',
      'stage-review',
    ]);
    expect(driven.reached).not.toContain('overlap-wait');
    expect(state.notified.map((entry) => entry.key)).toEqual(['pulls_ready']);
    expect(state.drafts).toHaveLength(1);
    expect(state.log.filter((line) => line === 'unheld:error_wait_released')).toHaveLength(1);
  });

  test('records on its wait before review each claimed run that changes the same lines differently, why and when it checks again', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    await drive(flow(state, minimatch), state, team);
    expect(state.stored.get('early-wait')).toMatchObject({
      holding: {
        until: '2026-01-02T03:34:05.000Z',
        by: [{ title: claimant(otherMinimatch).title, link: otherPull, why: 'lines' }],
      },
    });
    expect(state.stored.get('stage-review')).not.toHaveProperty('holding');
  });

  test('goes on to review after waiting 3 days before it, and claims nothing there', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 3 * 24 * 3600 * 1000);
      },
    ];
    state.effects['review'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'early-wait')).toHaveLength(1);
    const reviewing = Reviewable.parse(state.stored.get('stage-review'));
    expect(reviewing.waiting).toEqual({ since: '2026-01-02T03:04:05.000Z', near: [] });
    expect(reviewing.hunks).toBeUndefined();
    expect(state.drafts).toHaveLength(1);
  });

  test('shares one 3-day limit between the wait before review and the wait before the claim', async () => {
    const day = 24 * 3600 * 1000;
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 2 * day);
        now.claims = [];
      },
    ];
    claimedDuringReview(state, [claimant(otherMinimatch)]);
    state.effects['overlap-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + day);
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'early-wait')).toHaveLength(1);
    expect(driven.reached.filter((step) => step === 'overlap-wait')).toHaveLength(1);
    expect(state.drafts[0]?.body).toContain(otherPull);
  });

  test('waits for another claimed run that inserts other lines at the same spot, then pushes once it is gone', async () => {
    const state = world();
    claimedDuringReview(state, [claimant(appended(tarLine))]);
    state.effects['overlap-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, appended(zlibLine)), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('overlap-wait');
    expect(state.drafts).toHaveLength(1);
    expect(state.log.filter((line) => line === 'unheld:error_wait_released')).toHaveLength(1);
  });

  test('never ends a yarn resolution as covered by an open run that upgrades eight other packages in the neighbouring lines', async () => {
    const state = world();
    claimedDuringReview(state, [
      { title: 'Upgrade eight packages', pull: otherPull, hunks: eightUpgrades },
    ]);
    state.effects['overlap-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, resolution), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('overlap-wait');
    expect(state.log).toContain('forge:branch');
  });

  test('follows a change another claimed run makes on lines a commit above moved', async () => {
    const state = world();
    state.claims = [claimant(shifted(minimatch, 5))];
    state.effects['early-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    await drive(flow(state, minimatch), state, team);
    expect(state.stored.get('early-wait')).toMatchObject({ holding: { by: [{ why: 'covers' }] } });
  });

  test('follows a change that inserts the very lines another claimed run inserts at the same spot, pushing nothing while it is open', async () => {
    const state = world();
    state.claims = [claimant(appended(tarLine))];
    state.effects['early-wait'] = [
      (now) => {
        expect(now.log).not.toContain('forge:branch');
        now.claims = [];
      },
    ];
    await drive(flow(state, appended(tarLine)), state, team);
    expect(state.stored.get('early-wait')).toMatchObject({ holding: { by: [{ why: 'covers' }] } });
  });

  /**
   * Drives a run to its claim and returns the state it claimed with, as a run that parked after its claim comes back with it.
   * @returns The claimed state.
   */
  async function claimedState() {
    const state = world();
    await drive(flow(state, minimatch), state, team);
    return Vetted.parse(state.stored.get('branch'));
  }

  test('a run that comes back to its claim after it claimed follows a run that claimed the same change meanwhile, pushing nothing while it is open', async () => {
    const claimed = await claimedState();
    expect(claimed.claimed).toBe(true);
    const again = world();
    again.claims = [claimant(minimatch)];
    again.effects['overlap-wait'] = [
      (now) => {
        expect(now.log).not.toContain('forge:branch');
        now.claims = [];
      },
    ];
    const driven = await drive(flow(again, minimatch), again, claimed, 'claim');
    expect(driven.reached.slice(0, 2)).toEqual(['claim', 'overlap-wait']);
    expect(again.stored.get('overlap-wait')).toMatchObject({ covering: { pull: otherPull } });
  });

  test('a run that comes back to its claim after it claimed waits for a run that claimed the same lines differently meanwhile, and pushes only once it is gone', async () => {
    const claimed = await claimedState();
    const again = world();
    again.claims = [claimant(otherMinimatch)];
    again.effects['overlap-wait'] = [
      (now) => {
        expect(now.log).not.toContain('forge:branch');
        now.claims = [];
      },
    ];
    const driven = await drive(flow(again, minimatch), again, claimed, 'claim');
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.slice(0, 2)).toEqual(['claim', 'overlap-wait']);
    expect(again.log).toContain('forge:branch');
  });

  test('waits silently for another open run that changes the same lines differently, and goes on once it is gone', async () => {
    const state = world();
    claimedDuringReview(state, [claimant(otherMinimatch)]);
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

  test('counts only the time the run spent waiting, so a long review between the waits leaves the rest of the 3 days', async () => {
    const day = 24 * 3600 * 1000;
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 2 * day);
        now.claims = [];
      },
    ];
    state.effects['review'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 5 * day);
        now.claims = [claimant(otherMinimatch)];
      },
    ];
    state.effects['overlap-wait'] = [
      (now) => {
        now.claims = [];
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'overlap-wait')).toHaveLength(1);
    expect(state.drafts[0]?.body).not.toContain(otherPull);
  });

  test('a wait already under way before its count was kept counts from when it began', async () => {
    const state = world();
    state.claims = [claimant(otherMinimatch)];
    state.effects['early-wait'] = [
      (now) => {
        const kept = Reviewable.parse(now.stored.get('early-wait'));
        const { overlapFrom: _from, overlapWaited: _waited, ...before } = kept;
        now.stored.set('early-wait', before);
        now.now = new Date(now.now.getTime() + 3 * 24 * 3600 * 1000);
      },
    ];
    const driven = await drive(flow(state, minimatch), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'early-wait')).toHaveLength(1);
    expect(driven.reached).not.toContain('overlap-wait');
    expect(state.drafts[0]?.body).toContain(otherPull);
  });

  test('goes on after waiting 3 days for a run that still changes the same lines differently, naming its pull request', async () => {
    const state = world();
    claimedDuringReview(state, [claimant(otherMinimatch)]);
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
