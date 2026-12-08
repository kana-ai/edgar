import { describe, expect, test } from 'bun:test';
import {
  changedLines,
  diffStat,
  findingKey,
  laterOf,
  leftOf,
  openOf,
  settled,
  rerunnable,
  statPathLimit,
  isTestFile,
  nextRound,
  outsideFindings,
  parkReason,
  reviewLimits,
  reviewedTree,
  type Finding,
  type RoundFacts,
} from '../../src/verdicts/review';

const plan = ['src/button.ts', 'src/form.ts'];
const finding: Finding = { id: 'f1', path: 'src/button.ts', summary: 'Submits twice.' };

/**
 * Builds the facts of one round, with defaults for what a case does not care about.
 * @param round The round number.
 * @param facts The facts that differ from the defaults.
 * @returns The round's facts.
 */
function round(round: number, facts: Partial<RoundFacts> = {}): RoundFacts {
  return {
    round,
    changedPaths: ['src/button.ts'],
    diffLines: 40,
    fingerprint: { kind: 'computed', value: `tree-${round}` },
    upheld: [finding],
    dropped: [],
    reReviewed: true,
    unreviewed: null,
    ...facts,
  };
}

describe('nextRound', () => {
  test('starts the first round when nothing ran yet', () => {
    expect(nextRound([], reviewLimits, plan)).toEqual({ continue: true });
  });

  test('stops clean only when the last round was re-reviewed with no upheld finding', () => {
    expect(nextRound([round(1, { upheld: [] })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
    expect(nextRound([round(1, { upheld: [], reReviewed: false })], reviewLimits, plan)).toEqual({
      continue: true,
    });
  });

  test('a round whose reviewer could not read the change is never clean, and stops for a person', () => {
    const unread = round(1, { upheld: [], unreviewed: 'The shell failed.' });
    expect(nextRound([unread], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'unreviewed', reason: 'The shell failed.' },
    });
  });

  test('minor findings never keep the loop going: a round that upholds only minor findings or suggestions is clean', () => {
    const small: Finding[] = [
      { ...finding, severity: 'minor' },
      { ...finding, id: 'f2', path: 'src/form.ts', severity: 'suggestion', summary: 'Logs twice.' },
    ];
    expect(nextRound([round(1, { upheld: small })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
    const churn = [1, 2].map((number) =>
      round(number, {
        upheld: [
          { ...finding, severity: 'major', summary: `Major ${number}.` },
          ...small.map((each) => ({ ...each, summary: `${each.summary} ${number}` })),
        ],
      }),
    );
    expect(nextRound([...churn, round(3, { upheld: small })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
  });

  test('the same major findings upheld again stop the loop as repeated, whatever minor findings change beside them', () => {
    const major: Finding = { ...finding, severity: 'major' };
    const again = [1, 2].map((number) =>
      round(number, {
        upheld: [major, { ...finding, id: 'f2', severity: 'minor', summary: `Minor ${number}.` }],
      }),
    );
    expect(nextRound(again, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'repeated' },
    });
  });

  test('counts the review rounds of the plans before a replan toward review_passes, leaving a new plan one fix round', () => {
    expect(nextRound([fresh(1)], reviewLimits, plan, 5)).toEqual({ continue: true });
    expect(nextRound([fresh(1), fresh(2)], reviewLimits, plan, 5)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 3 },
    });
    expect(nextRound([fresh(1), fresh(2)], reviewLimits, plan, 0)).toEqual({ continue: true });
  });

  test('a dropped finding does not hold the loop open', () => {
    const dropped = [{ finding, reason: 'could not reproduce' }];
    expect(nextRound([round(1, { upheld: [], dropped })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
  });

  /**
   * Builds a round whose one upheld finding says something of its own, so no two rounds find the same.
   * @param number The round number.
   * @param facts The facts that differ from the defaults.
   * @returns The round's facts.
   */
  function fresh(number: number, facts: Partial<RoundFacts> = {}): RoundFacts {
    return round(number, { upheld: [{ ...finding, summary: `Problem ${number}.` }], ...facts });
  }

  test('goes on while upheld findings remain, until the rounds review_passes allows', () => {
    const history = [1, 2].map((number) => fresh(number));
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
    const longer = [1, 2, 3, 4].map((number) => fresh(number));
    expect(nextRound(longer, { ...reviewLimits, passes: 5 }, plan)).toEqual({ continue: true });
  });

  test('stops when the last allowed round still has upheld findings that did not shrink', () => {
    const history = [1, 2, 3].map((number) => fresh(number));
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 3 },
    });
    expect(nextRound([...history, fresh(4)], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 4 },
    });
  });

  test('goes on past the rounds review_passes allows while the upheld findings shrink every round', () => {
    const findings = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...finding, id: `f${index}` }));
    const history = [4, 3, 2, 1].map((count, index) =>
      round(index + 1, { upheld: findings(count) }),
    );
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
  });

  test('stops when a round upholds the same findings as the round before, whatever their ids', () => {
    const renamed = { ...finding, id: 'f9' };
    const history = [round(1), round(2, { upheld: [renamed] })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'repeated' },
    });
  });

  test('a clean fifth round is clean', () => {
    const history = [round(1), round(2), round(3), round(4), round(5, { upheld: [] })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
  });

  test('a fix that touches a path outside the plan, round 1 and tests is no stop', () => {
    const history = [
      fresh(1, { changedPaths: ['src/button.ts', 'src/extra.ts'] }),
      fresh(2, {
        changedPaths: ['src/button.ts', 'src/extra.ts', 'tests/button.test.ts', 'src/server.ts'],
      }),
    ];
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
  });

  test('stops on growth above 1.5 times the round 1 lines', () => {
    const history = [fresh(1, { diffLines: 40 }), fresh(2, { diffLines: 61 })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'growth', lines: 61, files: 0, rounds: 2 },
    });
    expect(nextRound([fresh(1), fresh(2, { diffLines: 60 })], reviewLimits, plan)).toEqual({
      continue: true,
    });
  });

  test('stops on growth with more than two files beyond the plan, tests not counted', () => {
    const changedPaths = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.test.ts'];
    expect(nextRound([round(1, { changedPaths })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'growth', lines: 40, files: 3, rounds: 1 },
    });
    expect(
      nextRound([round(1, { changedPaths: changedPaths.slice(1) })], reviewLimits, plan),
    ).toEqual({ continue: true });
  });

  test('stops with no progress when the tree fingerprint did not change', () => {
    const same = { kind: 'computed', value: 'tree-same' } as const;
    const history = [round(1, { fingerprint: same }), round(2, { fingerprint: same })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'no_progress', fingerprint: 'tree-same' },
    });
  });

  test('stops with no progress when the tree comes back to any earlier round', () => {
    const tree = (value: string) => ({ kind: 'computed', value }) as const;
    const history = [
      round(1, { fingerprint: tree('tree-a') }),
      round(2, { fingerprint: tree('tree-b') }),
      round(3, { fingerprint: tree('tree-a') }),
    ];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'no_progress', fingerprint: 'tree-a' },
    });
  });

  test('a fingerprint that failed to compute never compares equal', () => {
    const failed = { kind: 'failed' } as const;
    const history = [fresh(1, { fingerprint: failed }), fresh(2, { fingerprint: failed })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
  });

  test('a review after a round that upheld nothing, on the same tree, goes to the fixer, since no fix ran between them', () => {
    const tree: RoundFacts['fingerprint'] = { kind: 'computed', value: 'tree-2' };
    const history = [
      fresh(1, { upheld: [finding, { ...finding, id: 'f2', summary: 'Resets early.' }] }),
      round(2, { upheld: [], fingerprint: tree }),
      fresh(3, { fingerprint: tree }),
    ];
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
  });

  test('past review_passes, findings shrink against the last round that upheld any, and a fix that changed nothing still stops', () => {
    const tree: RoundFacts['fingerprint'] = { kind: 'computed', value: 'tree-2' };
    const same = [
      fresh(1),
      round(2, { upheld: [], fingerprint: tree }),
      fresh(3, { fingerprint: tree }),
    ];
    expect(nextRound(same, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 3 },
    });
    const back = [...same, fresh(4, { fingerprint: tree })];
    expect(nextRound(back, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'no_progress', fingerprint: 'tree-2' },
    });
  });

  test('a round that upholds what the last round with findings upheld repeats it, even with a round that upheld nothing between them', () => {
    const history = [round(1), round(2, { upheld: [] }), round(3)];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'repeated' },
    });
  });

  test('a history out of order is a bug', () => {
    expect(() => nextRound([round(2)], reviewLimits, plan)).toThrow();
  });
});

describe('settled', () => {
  const major: Finding = { ...finding, id: 'f1', severity: 'major', summary: 'Loses the order.' };
  const minor: Finding = { ...finding, id: 'f2', severity: 'minor', summary: 'Names it badly.' };
  const elsewhere: Finding = { ...minor, id: 'f3', path: 'src/other.ts', summary: 'Logs it.' };
  const unrated: Finding = { ...finding, id: 'f4', summary: 'Drops the error.' };

  test('sends every finding that drives the loop to the fixer, and a first-seen minor in a file the first round touched with them', () => {
    expect(settled([round(1, { upheld: [major, minor, elsewhere, unrated] })], 0)).toEqual({
      fix: [major, minor, unrated],
      later: [elsewhere],
    });
  });

  test('leaves for later the minor findings of a round with none that drives the loop, and a minor an earlier round upheld', () => {
    const rounds = [
      round(1, { upheld: [minor] }),
      round(2, { upheld: [major, { ...minor, id: 'm2' }] }),
    ];
    expect(settled(rounds, 0)).toEqual({ fix: [], later: [minor] });
    expect(settled(rounds, 1)).toEqual({ fix: [major], later: [{ ...minor, id: 'm2' }] });
    expect(laterOf(rounds)).toEqual([minor]);
  });

  test('a finding a fixer left is never sent again, and a left blocker or major stays open, listed first when it is a blocker', () => {
    const blocker: Finding = {
      ...finding,
      id: 'b1',
      severity: 'blocker',
      summary: 'Drops the data.',
    };
    const rounds = [
      round(1, { upheld: [blocker, minor], left: ['b1', 'f2'] }),
      round(2, { upheld: [{ ...blocker, id: 'b2' }, major] }),
    ];
    expect(settled(rounds, 1)).toEqual({ fix: [major], later: [] });
    expect(leftOf(rounds)).toEqual([blocker]);
    expect(laterOf(rounds)).toEqual([minor]);
    expect(openOf(rounds)).toEqual([blocker, major]);
  });
});

describe('reviewedTree', () => {
  /** A run that pushed nothing since its last review round. */
  const untouched = { repairs: 0, catchUp: { count: 0 } };

  test('is the tree the last round read while nothing was pushed since', () => {
    expect(reviewedTree(untouched)).toBe(true);
  });

  test.each([
    ['a CI repair', { ...untouched, repairs: 1 }],
    ['a catch-up', { ...untouched, catchUp: { count: 1 } }],
    ['a hand-over', { ...untouched, handed: 0 }],
  ])('is not once %s pushed a new tree', (_what, state) => {
    expect(reviewedTree(state)).toBe(false);
  });
});

describe('outsideFindings', () => {
  test('lists each real defect outside the change once over every round, and no other drop', () => {
    const guard: Finding = { id: 'f3', path: 'lib/guard.ts', summary: 'Reaches another address.' };
    const rounds = [
      round(1, {
        dropped: [
          { finding: guard, reason: 'Never called.', kind: 'unrelated' },
          { finding, reason: 'The test passes.', kind: 'disproved' },
          { finding: { ...finding, id: 'f9' }, reason: 'Old.' },
        ],
      }),
      round(2, {
        dropped: [{ finding: { ...guard, id: 'f7' }, reason: 'Again.', kind: 'unrelated' }],
      }),
    ];
    expect(outsideFindings({ rounds })).toEqual([guard]);
  });
});

describe('isTestFile', () => {
  test.each([
    'tests/button.ts',
    'src/__tests__/form.ts',
    'spec/models/user_spec.rb',
    'src/button.test.ts',
    'src/button.spec.tsx',
    'pkg/server_test.go',
    'app/test_views.py',
  ])('%s is a test file', (path) => {
    expect(isTestFile(path)).toBe(true);
  });

  test.each(['src/button.ts', 'src/testing.ts', 'src/contest/form.ts', 'latest.ts'])(
    '%s is not a test file',
    (path) => {
      expect(isTestFile(path)).toBe(false);
    },
  );
});

describe('parkReason', () => {
  test.each([
    [
      { kind: 'repeated' } as const,
      [finding],
      'The review found the same problems again after my fix, and one review finding is still open: Submits twice.',
    ],
    [
      { kind: 'growth', lines: 90, files: 3, rounds: 2 } as const,
      [finding, finding],
      'My fixes grew the change to 90 lines and 3 files outside the plan, and 2 review findings are still open: Submits twice.',
    ],
    [
      { kind: 'growth', lines: 61, files: 0, rounds: 3 } as const,
      [finding],
      'My fixes grew the change to 61 lines, and one review finding is still open: Submits twice.',
    ],
    [
      { kind: 'growth', lines: 40, files: 3, rounds: 1 } as const,
      [finding],
      'My change touches 3 files outside the plan, and one review finding is still open: Submits twice.',
    ],
    [
      { kind: 'no_progress', fingerprint: 'a'.repeat(40) } as const,
      [finding],
      'My last fix brought the code back to an earlier version, and one review finding is still open: Submits twice.',
    ],
    [
      { kind: 'passes', rounds: 4 } as const,
      [finding, finding],
      'I ran 4 review rounds, as many as this workspace allows while the findings do not shrink, and 2 review findings are still open: Submits twice.',
    ],
  ])(
    'says what stopped %o, the findings left and the first of them, for the planner and the card',
    (stop, left, reason) => {
      expect(parkReason(stop, left)).toBe(reason);
    },
  );

  test('a review that could not read the change says so, and why', () => {
    expect(parkReason({ kind: 'unreviewed', reason: 'The shell failed' }, [])).toBe(
      "I couldn't review my change, so nobody has checked it. The shell failed.",
    );
  });

  test('a review loop stops after three rounds unless review_passes says otherwise', () => {
    expect(reviewLimits.passes).toBe(3);
  });
});

describe('changedLines', () => {
  test('counts added and removed lines, never the file headers', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' kept',
      '-old',
      '+new',
      '+added',
    ].join('\n');
    expect(changedLines(diff)).toBe(3);
  });
});

describe('diffStat', () => {
  test('counts the files by their headers and names them, and the added and removed lines, never the file headers', () => {
    const text = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      '-old',
      '+new',
      '+added',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -1,1 +0,0 @@',
      '-gone',
    ].join('\n');
    expect(diffStat({ text, cut: true })).toEqual({
      files: 2,
      added: 2,
      removed: 2,
      cut: true,
      paths: ['src/a.ts', 'src/b.ts'],
    });
  });

  test('counts a removed line that starts with two dashes and an added line that starts with two pluses', () => {
    const text = [
      'diff --git a/q.sql b/q.sql',
      '--- a/q.sql',
      '+++ b/q.sql',
      '@@ -1,1 +1,1 @@',
      '--- an old comment',
      '+++ x',
    ].join('\n');
    expect(diffStat({ text, cut: false })).toEqual({
      files: 1,
      added: 1,
      removed: 1,
      cut: false,
      paths: ['q.sql'],
    });
  });

  test.each([
    ['a non-ASCII name', 'caf\\303\\251.ts', 'café.ts'],
    ['a name with a tab', 'one\\ttwo.ts', 'one\ttwo.ts'],
  ])(
    'counts and names a file git quotes for %s, and never counts its header lines',
    (_case, quoted, path) => {
      const text = [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        `diff --git "a/${quoted}" "b/${quoted}"`,
        `--- "a/${quoted}"`,
        `+++ "b/${quoted}"`,
        '@@ -1 +1,2 @@',
        '-x',
        '+y',
        '+z',
      ].join('\n');
      expect(diffStat({ text, cut: false })).toEqual({
        files: 2,
        added: 3,
        removed: 2,
        cut: false,
        paths: ['src/a.ts', path],
      });
    },
  );

  test('names a deleted file by its old path', () => {
    const text = 'diff --git a/gone.ts b/gone.ts\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x';
    expect(diffStat({ text, cut: false }).paths).toEqual(['gone.ts']);
  });

  test('names a renamed file by its new path, and lists at most the path limit while counting every file', () => {
    const renamed =
      'diff --git a/old name.ts b/new name.ts\n--- a/old name.ts\t\n+++ b/new name.ts\t';
    expect(diffStat({ text: renamed, cut: false }).paths).toEqual(['new name.ts']);
    const many = Array.from({ length: statPathLimit + 5 }, (_, index) => {
      return `diff --git a/f${index}.ts b/f${index}.ts\n--- a/f${index}.ts\n+++ b/f${index}.ts`;
    }).join('\n');
    const stat = diffStat({ text: many, cut: false });
    expect([stat.files, stat.paths?.length, stat.paths?.at(-1)]).toEqual([
      statPathLimit + 5,
      statPathLimit,
      `f${statPathLimit - 1}.ts`,
    ]);
  });
});

describe('findingKey', () => {
  test('case, runs of whitespace and trailing punctuation give the same key', () => {
    const loud = { ...finding, summary: '  SUBMITS\n  twice  !?' };
    expect(findingKey(loud)).toBe(findingKey(finding));
    expect(findingKey(finding)).toBe('src/button.ts\nsubmits twice');
  });

  test('a different path or a different number gives a different key', () => {
    const counted = { ...finding, summary: 'Submits 2 times.' };
    expect(findingKey({ ...finding, path: 'src/form.ts' })).not.toBe(findingKey(finding));
    expect(findingKey({ ...counted, summary: 'Submits 3 times.' })).not.toBe(findingKey(counted));
  });
});

describe('rerunnable', () => {
  const recorded = {
    ...finding,
    id: 'old-1',
    evidence: 'Ran `bun test tests/button.test.ts`: two calls.',
  };
  const current = { ...finding, id: 'f9', summary: 'submits twice' };
  const last = round(1, { upheld: [recorded] });
  const rerun = [{ id: 'f9', earlier: 'old-1', evidence: recorded.evidence }];

  test('a finding upheld with evidence last round, in a file the fix did not touch, is re-run', () => {
    expect(rerunnable([current], [last], ['src/form.ts'])).toEqual(rerun);
  });

  test('a finding in a file the last fix touched is not', () => {
    expect(rerunnable([current], [last], ['src/button.ts'])).toEqual([]);
  });

  test('a finding the last round dropped is not', () => {
    const dropped = round(1, { upheld: [], dropped: [{ finding: recorded, reason: 'Not real.' }] });
    expect(rerunnable([current], [dropped], ['src/form.ts'])).toEqual([]);
  });

  test('a finding upheld with no evidence is not', () => {
    const bare = round(1, { upheld: [finding] });
    expect(rerunnable([current], [bare], ['src/form.ts'])).toEqual([]);
  });

  test("nothing is re-run when the fix's paths are unknown", () => {
    expect(rerunnable([current], [last], undefined)).toEqual([]);
  });

  test('a check only a person can run is not', () => {
    const checked = round(1, { upheld: [], personChecks: [{ ...recorded, personCheck: true }] });
    expect(rerunnable([current], [checked], ['src/form.ts'])).toEqual([]);
    expect(rerunnable([{ ...current, personCheck: true }], [last], ['src/form.ts'])).toEqual([]);
  });

  test('a finding whose evidence names a file the fix touched is not', () => {
    expect(rerunnable([current], [last], ['tests/button.test.ts'])).toEqual([]);
  });

  test('only the last round counts', () => {
    expect(rerunnable([current], [last, round(2, { upheld: [] })], ['src/form.ts'])).toEqual([]);
  });
});
