import { describe, expect, test } from 'bun:test';
import {
  changedLines,
  isTestFile,
  nextRound,
  parkQuestion,
  parkRecommendation,
  reviewLimits,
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

  test('a dropped finding does not hold the loop open', () => {
    const dropped = [{ finding, reason: 'could not reproduce' }];
    expect(nextRound([round(1, { upheld: [], dropped })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
  });

  test('goes on while upheld findings remain, until the rounds review_passes allows', () => {
    const history = [1, 2].map((number) => round(number));
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
    const longer = [1, 2, 3, 4].map((number) => round(number));
    expect(nextRound(longer, { ...reviewLimits, passes: 5 }, plan)).toEqual({ continue: true });
  });

  test('stops for a person when the last allowed round still has upheld findings', () => {
    const history = [1, 2, 3].map((number) => round(number));
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 3 },
    });
    expect(nextRound([...history, round(4)], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'passes', rounds: 4 },
    });
  });

  test('a clean fifth round is clean', () => {
    const history = [round(1), round(2), round(3), round(4), round(5, { upheld: [] })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'clean' },
    });
  });

  test('stops on scope when the fixer touched a path outside plan, round 1 and tests', () => {
    const history = [
      round(1, { changedPaths: ['src/button.ts', 'src/extra.ts'] }),
      round(2, {
        changedPaths: ['src/button.ts', 'src/extra.ts', 'tests/button.test.ts', 'src/server.ts'],
      }),
    ];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'scope', paths: ['src/server.ts'] },
    });
  });

  test('stops on growth above 1.5 times the round 1 lines', () => {
    const history = [round(1, { diffLines: 40 }), round(2, { diffLines: 61 })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'growth', lines: 61, files: 0 },
    });
    expect(nextRound([round(1), round(2, { diffLines: 60 })], reviewLimits, plan)).toEqual({
      continue: true,
    });
  });

  test('stops on growth with more than two files beyond the plan, tests not counted', () => {
    const changedPaths = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.test.ts'];
    expect(nextRound([round(1, { changedPaths })], reviewLimits, plan)).toEqual({
      continue: false,
      stop: { kind: 'growth', lines: 40, files: 3 },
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
    const history = [round(1, { fingerprint: failed }), round(2, { fingerprint: failed })];
    expect(nextRound(history, reviewLimits, plan)).toEqual({ continue: true });
  });

  test('a history out of order is a bug', () => {
    expect(() => nextRound([round(2)], reviewLimits, plan)).toThrow();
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

describe('parkQuestion', () => {
  test.each([
    { kind: 'scope', paths: ['src/server.ts'] } as const,
    { kind: 'growth', lines: 90, files: 3 } as const,
    { kind: 'no_progress', fingerprint: 'tree-1' } as const,
  ])('parks %o with three options and no default', (stop) => {
    const question = parkQuestion(stop, [finding]);
    expect(question.options.map((option) => option.id)).toEqual(['one_more_round', 'ship', 'stop']);
    expect(Object.keys(question)).toEqual(['question', 'options']);
  });

  test.each([
    [
      { kind: 'scope', paths: ['src/server.ts'] } as const,
      [finding],
      'My fixes changed files outside the plan (src/server.ts), and one review finding is still open.',
    ],
    [
      { kind: 'scope', paths: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] } as const,
      [],
      'My fixes changed files outside the plan (a.ts, b.ts, c.ts and 2 more), and no review finding is left.',
    ],
    [
      { kind: 'growth', lines: 90, files: 3 } as const,
      [finding, finding],
      'My fixes grew the change to 90 lines and 3 files outside the plan, and 2 review findings are still open.',
    ],
    [
      { kind: 'growth', lines: 61, files: 0 } as const,
      [finding],
      'My fixes grew the change to 61 lines, and one review finding is still open.',
    ],
    [
      { kind: 'no_progress', fingerprint: 'a'.repeat(40) } as const,
      [finding],
      'My last fix brought the code back to an earlier version, and one review finding is still open.',
    ],
    [
      { kind: 'passes', rounds: 3 } as const,
      [finding, finding],
      'I ran 3 review rounds, as many as this workspace allows before a person decides, and 2 review findings are still open.',
    ],
  ])('says what stopped %o in one plain sentence, then the choice', (stop, left, situation) => {
    const { question } = parkQuestion(stop, left);
    expect(question.prompt).toBe(
      `${situation} Should I try one more round, ship it as it is, or stop? Answer wherever I asked this; I use the first answer.`,
    );
    expect(question.brief).toBe(
      `${situation.slice(0, -1)}; should I try one more round, ship it as it is, or stop?`,
    );
    expect(question.brief.length).toBeLessThanOrEqual(240);
  });

  test('a review that could not read the change says so, and that one more round reviews it again', () => {
    const question = parkQuestion({ kind: 'unreviewed', reason: 'The shell failed' }, []);
    expect(question.question.brief).toBe(
      "I couldn't review my change, so nobody has checked it yet; should I try one more round, ship it as it is, or stop?",
    );
    expect(question.question.prompt).toBe(
      "I couldn't review my change, so nobody has checked it yet. The shell failed. Another round would review it again. Should I try one more round, ship it as it is, or stop? Answer wherever I asked this; I use the first answer.",
    );
    expect(question.options.map((option) => option.id)).toEqual(['one_more_round', 'ship', 'stop']);
  });

  test('a review loop stops after three rounds unless review_passes says otherwise', () => {
    expect(reviewLimits.passes).toBe(3);
  });
});

describe('parkRecommendation', () => {
  const rounds = (...counts: number[]) =>
    counts.map((count) => ({ upheld: Array.from({ length: count }) }));
  test.each([
    [{ kind: 'passes', rounds: 3 } as const, rounds(2, 2, 1), 'one_more_round' as const],
    [{ kind: 'passes', rounds: 3 } as const, rounds(1, 1, 1), 'stop' as const],
    [{ kind: 'unreviewed', reason: 'r' } as const, rounds(1), 'one_more_round' as const],
    [{ kind: 'no_progress', fingerprint: 'f' } as const, rounds(2, 1), 'stop' as const],
    [{ kind: 'scope', paths: ['a.ts'] } as const, rounds(2, 1), 'stop' as const],
    [{ kind: 'growth', lines: 90, files: 3 } as const, rounds(2, 1), 'stop' as const],
  ])('recommends %o after rounds %o: %s, never ship', (stop, done, expected) => {
    expect(parkRecommendation(stop, done)).toBe(expected);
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
