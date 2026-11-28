import { describe, expect, test } from 'bun:test';
import { formatEvents } from '../../src/commands/events';

describe('formatEvents', () => {
  test('prints one line per event with its position, time, type, actor and data', () => {
    const text = formatEvents([
      {
        n: 1,
        at: new Date('2026-01-02T03:04:05.000Z'),
        type: 'run_created',
        actor_kind: 'engine',
        actor_id: 'cli',
        data: {},
      },
      {
        n: 2,
        at: new Date('2026-01-02T03:04:06.000Z'),
        type: 'run_claimed',
        actor_kind: 'worker',
        actor_id: 'w1',
        data: { epoch: 1 },
      },
    ]);
    expect(text.split('\n')).toEqual([
      '  1  2026-01-02T03:04:05.000Z  run_created           engine:cli  {}',
      '  2  2026-01-02T03:04:06.000Z  run_claimed           worker:w1  {"epoch":1}',
    ]);
  });
});
