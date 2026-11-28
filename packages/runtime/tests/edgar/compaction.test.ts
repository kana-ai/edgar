import { describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { compact, type Turn } from '../../src/edgar/compaction';

const turns: readonly Turn[] = [
  {
    user: 'Fix the test.',
    steps: ['read a.ts', 'edited a.ts'],
    reply: 'Fixed: the import was wrong.',
  },
  { user: 'Now run it.', steps: ['ran bun test'], reply: 'All 12 tests pass.' },
];

describe('compact', () => {
  test('saves every turn first, then keeps user messages and final replies verbatim', async () => {
    const order: string[] = [];
    const result = await compact(
      turns,
      (turn): Promise<Result<void, string>> => {
        order.push(`save ${turn.user}`);
        return Promise.resolve(ok(undefined));
      },
      (steps) => {
        order.push(`summarize ${steps}`);
        return Promise.resolve(ok('Edited a.ts and ran the tests.'));
      },
    );
    expect(order).toEqual([
      'save Fix the test.',
      'save Now run it.',
      'summarize [turn 1] read a.ts\n[turn 1] edited a.ts\n[turn 2] ran bun test',
    ]);
    expect(result).toEqual({
      ok: true,
      value: [
        { role: 'user', content: 'Summary of the work so far:\nEdited a.ts and ran the tests.' },
        { role: 'user', content: 'Fix the test.' },
        { role: 'assistant', content: 'Fixed: the import was wrong.' },
        { role: 'user', content: 'Now run it.' },
        { role: 'assistant', content: 'All 12 tests pass.' },
      ],
    });
  });

  test('a failed save compacts nothing and never summarizes', async () => {
    const summarized: string[] = [];
    const result = await compact(
      turns,
      () => Promise.resolve(err('memory full')),
      (steps) => {
        summarized.push(steps);
        return Promise.resolve(ok('x'));
      },
    );
    expect([result, summarized]).toEqual([{ ok: false, error: 'memory full' }, []]);
  });
});
