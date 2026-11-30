import { describe, expect, test } from 'bun:test';
import { runMovePairs } from '../../migrations/0036_run_moves';
import { runMoves } from '../../tables';

describe('runMoves', () => {
  test('lists the same moves as the runs_move_check trigger of migration 0036', () => {
    const table = Object.entries(runMoves).flatMap(([from, targets]) =>
      targets.map((to) => `${from}>${to}`),
    );
    expect(table.toSorted()).toEqual(runMovePairs.map(([from, to]) => `${from}>${to}`).toSorted());
  });
});
