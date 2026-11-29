import { describe, expect, test } from 'bun:test';
import { HoldAnswer, ParkAnswer, RetryAnswer, RunInput, Slotted } from '../../src/flows/state';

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
});

describe('Slotted', () => {
  test('reads a state stored before instructions existed as one with none', () => {
    const stored = {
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
    const parsed = Slotted.safeParse(stored);
    expect(parsed.success && parsed.data.instructions).toEqual([]);
  });
});

describe('RunInput', () => {
  test('keeps the commit the item was seen on, and refuses one that is not a commit id', () => {
    const item = {
      upstreamId: 'acme/web#7',
      version: '1',
      authorId: 'member-1',
      title: 'The page is blank',
      body: 'Since this morning.',
      labels: [],
      url: 'https://example.com/acme/web/issues/7',
      state: 'open',
    };
    const seen = RunInput.safeParse({ trust: 'team', item: { ...item, seenCommit: 'abc1234' } });
    expect(seen.success && seen.data.item.seenCommit).toBe('abc1234');
    expect(RunInput.safeParse({ trust: 'team', item }).success).toBe(true);
    expect(
      RunInput.safeParse({ trust: 'team', item: { ...item, seenCommit: 'HEAD' } }).success,
    ).toBe(false);
  });
});
