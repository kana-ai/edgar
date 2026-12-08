import { describe, expect, expectTypeOf, test } from 'bun:test';
import type { RunItem } from '@edgar/engine';
import type { z } from 'zod';
import { cardAnswers } from '../../src/card/catalog';
import {
  ApplyAnswer,
  Finding,
  HoldAnswer,
  ParkAnswer,
  RetryAnswer,
  Reviewed,
  moveLimit,
  movesLeft,
  DropKind,
  proofOnly,
  RoundFacts,
  RunInput,
  Slotted,
  Vetting,
} from '../../src/shared/state';

describe('person answers', () => {
  test('an instruction alone means the choice to go on, and an option keeps an instruction beside it', () => {
    expect(RetryAnswer.parse({ text: 'Use Go 1.27.2 instead' })).toEqual({
      answer: 'one_more_round',
      text: 'Use Go 1.27.2 instead',
    });
    expect(ParkAnswer.parse({ text: 'Keep the API' })).toEqual({
      answer: 'one_more_round',
      text: 'Keep the API',
    });
    expect(ParkAnswer.parse({ answer: 'ship', text: 'Mention the flag' })).toEqual({
      answer: 'ship',
      text: 'Mention the flag',
    });
    expect(HoldAnswer.parse({ answer: 'stop' })).toEqual({ answer: 'stop' });
  });

  test('refuses an instruction alone where there is no choice to go on, an unknown option, a blank or too long instruction, and an unknown key', () => {
    const refused = [
      HoldAnswer.safeParse({ text: 'Open it anyway' }),
      RetryAnswer.safeParse({ answer: 'ship' }),
      RetryAnswer.safeParse({ text: '   ' }),
      RetryAnswer.safeParse({ text: 'x'.repeat(4001) }),
      RetryAnswer.safeParse({ answer: 'stop', body: 'Stop it' }),
      RetryAnswer.safeParse({}),
    ];
    expect(refused.map((parsed) => parsed.success)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(RetryAnswer.safeParse({ text: 'x'.repeat(4000) }).success).toBe(true);
  });

  test("every card.to-pr wait takes a comment's answer, which names who answered, and the web app's, which names nobody, and keeps who answered", () => {
    const options: Readonly<Record<string, string>> = {
      ask: 'work',
      'plan-ask': 'wait-for-a-fix',
      blocked: 'stop',
      park: 'ship',
      hold: 'ship',
      'ci-park': 'stop',
      'catch-up-park': 'stop',
      'approve-implement': 'go',
      'approve-review': 'go',
      'approve-bounce': 'go',
      'approve-vet': 'go',
      held: 'mark_ready',
    };
    expect(Object.keys(options).sort()).toEqual(Object.keys(cardAnswers).sort());
    const taken = Object.entries(cardAnswers).flatMap(([wait, schema]) => {
      const answer = options[wait];
      return [
        schema.safeParse({ answer, text: 'Keep the API', by: '583231' }),
        schema.safeParse({ answer }),
      ];
    });
    expect(taken.every((parsed) => parsed.success)).toBe(true);
    expect(ParkAnswer.parse({ text: 'Keep the API', by: '583231' })).toEqual({
      answer: 'one_more_round',
      text: 'Keep the API',
      by: '583231',
    });
    expect(RetryAnswer.safeParse({ answer: 'stop', by: 'x'.repeat(300) }).success).toBe(true);
    expect(RetryAnswer.safeParse({ answer: 'stop', by: 'x'.repeat(301) }).success).toBe(false);
  });

  test("the question after a pull request's review reads an option, an Apply with ids, or words alone as a discussion, each with who answered", () => {
    expect(ApplyAnswer.parse({ answer: 'apply', text: 'F1 F3', by: '583231' })).toEqual({
      answer: 'apply',
      text: 'F1 F3',
      by: '583231',
    });
    const discussed = ApplyAnswer.parse({ text: 'Why is this a problem?', by: '583231' });
    expect(discussed).toEqual({ answer: 'discuss', text: 'Why is this a problem?', by: '583231' });
    expect(ApplyAnswer.parse(discussed)).toEqual(discussed);
    expect(ApplyAnswer.parse({ answer: 'skip' })).toEqual({ answer: 'skip' });
    expect(ApplyAnswer.safeParse({ answer: 'approve' }).success).toBe(false);
  });
});

/** Every key of every shape a union may take. */
type KeysOf<T> = T extends unknown ? keyof T : never;

describe('RunInput', () => {
  test('takes every key of the card the feed stores in a run', () => {
    expectTypeOf<KeysOf<RunItem>>().toExtend<keyof z.input<typeof RunInput>['item']>();
  });

  test('reads a moved run stored before moves were counted as one move, and lets a finding move until its third move', () => {
    const item = {
      upstreamId: 'acme-1',
      version: '2026-11-28T05:00:00.000Z',
      authorId: 'logs:docker',
      title: 'api: timeout',
      body: 'Log incident.',
      labels: [],
      url: '',
      state: 'open',
    };
    const moved = {
      of: '01900000-0000-7000-8000-000000000001',
      repository: 'octo/web',
      reason: 'x',
    };
    const stored = RunInput.parse({ trust: 'team', item, moved });
    expect(stored.moved?.hops).toBe(1);
    const at = (hops: number) => RunInput.parse({ trust: 'team', item, moved: { ...moved, hops } });
    expect([movesLeft(RunInput.parse({ trust: 'team', item })), movesLeft(stored)]).toEqual([
      true,
      true,
    ]);
    expect([movesLeft(at(moveLimit - 1)), movesLeft(at(moveLimit))]).toEqual([true, false]);
  });

  test('carries the fingerprint of a sighting, and refuses a blank or too long one', () => {
    const item = {
      upstreamId: 'a1b2c3d4e5f60718-1780000000',
      version: '2026-11-28T05:00:00.000Z',
      authorId: 'logs:docker',
      title: 'api: timeout',
      body: 'Log incident.',
      labels: ['incident', 'error'],
      url: '',
      state: 'open',
      seenAt: '2026-11-28T05:00:00.000Z',
    };
    const read = (fingerprint: string) =>
      RunInput.safeParse({ trust: 'team', item: { ...item, fingerprint } }).success;
    expect(
      RunInput.parse({ trust: 'team', item: { ...item, fingerprint: 'a1b2c3d4e5f60718' } }).item
        .fingerprint,
    ).toBe('a1b2c3d4e5f60718');
    expect([read(''), read('x'.repeat(201)), read('x'.repeat(200))]).toEqual([false, false, true]);
  });

  test('carries the finding keys a scanner card holds, as the feed stores them, and refuses too many or too long', () => {
    const item = {
      upstreamId: '30023719',
      version: '2026-11-30T08:46:15.000Z',
      authorId: 'finding:aikido',
      title: 'medium sast: Potential file inclusion',
      body: 'Issue group.',
      labels: ['security', 'medium'],
      url: 'https://app.example.com/issues/30023719',
      state: 'open',
    };
    const read = (findings: readonly string[]) =>
      RunInput.safeParse({ trust: 'team', item: { ...item, findings } }).success;
    expect(
      RunInput.parse({ trust: 'team', item: { ...item, findings: ['30023719'] } }).item.findings,
    ).toEqual(['30023719']);
    expect([
      read(Array.from({ length: 101 }, (_, index) => String(index))),
      read(['x'.repeat(501)]),
      read(Array.from({ length: 100 }, () => 'x'.repeat(500))),
    ]).toEqual([false, false, true]);
  });
});

/**
 * A slotted state as a run stored it before instructions and line notes existed.
 * @returns The stored state.
 */
function storedSlotted() {
  return {
    input: {
      trust: 'team',
      item: {
        upstreamId: 'octo/example#12',
        version: '1',
        authorId: 'member-1',
        title: 'The button submits twice',
        body: 'Clicking it once sends two requests.',
        labels: [],
        url: 'https://example.com/octo/example/issues/12',
        state: 'open',
      },
      base: null,
    },
    project: {
      mount: 'github',
      repository: 'octo/example',
      defaultBranch: 'main',
      checks: [],
      ci: 'none',
      configuration: {},
    },
    reason: 'A bug.',
    replan: null,
    plan: {
      title: 'Submit once',
      type: 'bug-fix',
      paths: ['src/button.ts'],
      tests: ['button'],
      risk: 'low',
      riskReason: 'One handler.',
      summary: 'Debounce the submit.',
    },
    frozen: { input: {}, configuration: {}, digest: 'd' },
    slot: { path: '/slots/1', base: 'a'.repeat(40) },
    failures: [],
    rounds: [],
    asked: ['blocked'],
  };
}

describe('Slotted', () => {
  test('reads a state stored before instructions existed as one with none', () => {
    const stored = storedSlotted();
    const parsed = Slotted.safeParse(stored);
    expect(parsed.success && parsed.data.instructions).toEqual([]);
  });
});

describe('Finding', () => {
  const plain = { id: 'f1', path: 'src/button.ts', summary: 'Submits twice.' };

  test('reads a finding stored before line notes existed, and one with its lines, severity, reason and replacement', () => {
    expect(Finding.parse(plain)).toEqual(plain);
    const placed: z.infer<typeof Finding> = {
      ...plain,
      line: { start: 12, end: 14 },
      severity: 'major',
      why: 'A double click sends two orders.',
      suggestion: '',
    };
    expect(Finding.parse(placed)).toEqual(placed);
    expect(Finding.parse({ ...plain, line: { start: 3, end: 3 } }).line).toEqual({
      start: 3,
      end: 3,
    });
  });

  test('refuses lines that end before they start or start before the first, an unknown severity, and a replacement past its limit', () => {
    const refused = [
      { ...plain, line: { start: 14, end: 12 } },
      { ...plain, line: { start: 0, end: 2 } },
      { ...plain, severity: 'nit' },
      { ...plain, suggestion: 'x'.repeat(20_001) },
      { ...plain, why: '' },
    ].map((finding) => Finding.safeParse(finding).success);
    expect(refused).toEqual([false, false, false, false, false]);
  });

  test('cuts a long reason at a word instead of refusing it', () => {
    const why = Finding.parse({ ...plain, why: 'word '.repeat(300) }).why ?? '';
    expect(why.length).toBeLessThanOrEqual(1000);
    expect(why.endsWith('word')).toBe(true);
  });
});

describe('Reviewed', () => {
  test('reads a round stored before line notes and the risk existed', () => {
    const plain = { id: 'f1', path: 'src/button.ts', summary: 'Submits twice.' };
    const round: z.input<typeof RoundFacts> = {
      round: 1,
      changedPaths: ['src/button.ts'],
      diffLines: 2,
      fingerprint: { kind: 'computed', value: 'tree-1' },
      upheld: [plain],
      dropped: [{ finding: { ...plain, id: 'f2' }, reason: 'Not real.' }],
      reReviewed: true,
    };
    const parsed = Reviewed.safeParse({
      ...storedSlotted(),
      rounds: [round],
      test: null,
      proof: 'not_a_bug',
      verify: { verdict: 'passed', checks: [] },
    });
    expect(parsed.success && parsed.data.rounds[0]).toEqual({ ...round, unreviewed: null });
  });

  test("reads a round with the bouncer's evidence on a finding and what the fixer changed", () => {
    const plain = { id: 'f1', path: 'src/button.ts', summary: 'Submits twice.' };
    const round: z.input<typeof RoundFacts> = {
      round: 1,
      changedPaths: ['src/button.ts'],
      diffLines: 2,
      fingerprint: { kind: 'computed', value: 'tree-1' },
      upheld: [{ ...plain, evidence: 'Two requests on one click.' }],
      dropped: [],
      reReviewed: true,
      changed: 'Ignored the second submit.',
    };
    expect(RoundFacts.parse(round)).toEqual({ ...round, unreviewed: null });
    const long = RoundFacts.parse({ ...round, changed: 'word '.repeat(500) }).changed ?? '';
    expect(long).toBe('word '.repeat(400).trim());
  });

  test('reads a drop with each closed kind and a minor finding, keeps a drop stored without a kind as it was, and refuses any other kind', () => {
    const plain = { id: 'f1', path: 'src/button.ts', summary: 'Submits twice.' };
    const round = {
      round: 1,
      changedPaths: ['src/button.ts'],
      diffLines: 2,
      fingerprint: { kind: 'failed' },
      upheld: [{ ...plain, severity: 'minor' }],
      reReviewed: true,
    };
    for (const kind of DropKind.options) {
      const dropped = [{ finding: plain, reason: 'Why.', kind }];
      expect(RoundFacts.parse({ ...round, dropped }).dropped).toEqual(dropped);
    }
    expect(DropKind.options).toEqual([
      'disproved',
      'unreproduced',
      'taste',
      'duplicate',
      'unrelated',
      'preexisting',
    ]);
    const old = [{ finding: plain, reason: 'Not real.' }];
    expect(RoundFacts.parse({ ...round, dropped: old }).dropped[0]).not.toHaveProperty('kind');
    const minor = [{ finding: plain, reason: 'Minor; does not block.', kind: 'minor' }];
    expect(RoundFacts.safeParse({ ...round, dropped: minor }).success).toBe(false);
  });

  test('reads the paths the fix before a round changed, from 1 to 500 characters each and at most 100 of them', () => {
    const round = {
      round: 2,
      changedPaths: ['src/button.ts'],
      diffLines: 2,
      fingerprint: { kind: 'failed' },
      upheld: [],
      dropped: [],
      reReviewed: true,
    };
    const fixedPaths = ['src/button.ts', 'a'.repeat(500)];
    expect(RoundFacts.parse({ ...round, fixedPaths }).fixedPaths).toEqual(fixedPaths);
    expect(RoundFacts.parse({ ...round, fixedPaths: [] }).fixedPaths).toEqual([]);
    expect(RoundFacts.parse(round)).not.toHaveProperty('fixedPaths');
    const many = Array.from({ length: 101 }, (_, index) => `src/f${index}.ts`);
    for (const wrong of [[''], ['a'.repeat(501)], many, undefined])
      expect(RoundFacts.safeParse({ ...round, fixedPaths: wrong }).success).toBe(false);
  });
});

describe('proofOnly', () => {
  const held: z.infer<typeof Vetting> = {
    untested: [{ what: 'The e2e journey', why: 'Only a full test deployment runs it' }],
    risk: 'medium',
    riskReason: 'My session cannot run the journey',
    verdict: 'hold',
    question: 'Can a person run the journey',
    recommendation: 'ship',
    personChecks: ['The journey has no deployment result (e2e/specs/journey/spec.yaml)'],
  };
  const left = { what: 'Double submit', why: 'Upheld', path: 'src/button.ts' };

  test('a hold with nothing left open, no push nobody judged and no part declined asks only for proof', () => {
    expect(proofOnly(held)).toBe(true);
    expect(proofOnly({ ...held, leftOpen: [], partEndings: [] })).toBe(true);
  });

  test('a hold for what review left open, a push nobody judged or a declined part asks for more than proof, and a ship holds nothing', () => {
    expect(proofOnly({ ...held, leftOpen: [left] })).toBe(false);
    expect(proofOnly({ ...held, unjudged: true })).toBe(false);
    expect(proofOnly({ ...held, partEndings: ['octo/other: declined: not needed'] })).toBe(false);
    expect(proofOnly({ ...held, verdict: 'ship' })).toBe(false);
  });
});
