import { describe, expect, expectTypeOf, test } from 'bun:test';
import type { RunItem } from '@edgar/engine';
import type { z } from 'zod';
import { HoldAnswer, ParkAnswer, RetryAnswer, RunInput, Slotted } from '../../src/shared/state';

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

/** Every key of every shape a union may take. */
type KeysOf<T> = T extends unknown ? keyof T : never;

describe('RunInput', () => {
  test('takes every key of the card the feed stores in a run', () => {
    expectTypeOf<KeysOf<RunItem>>().toExtend<keyof z.input<typeof RunInput>['item']>();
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
