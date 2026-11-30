import { describe, expect, expectTypeOf, test } from 'bun:test';
import { ok } from '@edgar/core';
import {
  eventTypes,
  moveRun,
  runMoves,
  runStatuses,
  type RunMove,
  type RunMoveTo,
  type RunStatus,
} from '../../src/machine/run';

const legal: readonly (readonly [RunStatus, RunStatus])[] = [
  ['pending', 'claimed'],
  ['pending', 'cancelled'],
  ['pending', 'failed'],
  ['claimed', 'running'],
  ['claimed', 'pending'],
  ['claimed', 'cancelled'],
  ['claimed', 'parked'],
  ['running', 'waiting'],
  ['running', 'pending'],
  ['running', 'succeeded'],
  ['running', 'failed'],
  ['running', 'cancelled'],
  ['running', 'parked'],
  ['waiting', 'pending'],
  ['waiting', 'failed'],
  ['waiting', 'cancelled'],
  ['parked', 'pending'],
  ['parked', 'cancelled'],
  ['parked', 'failed'],
];

const illegal = runStatuses
  .flatMap((from) => runStatuses.map((to): readonly [RunStatus, RunStatus] => [from, to]))
  .filter(
    ([from, to]) => !legal.some(([legalFrom, legalTo]) => legalFrom === from && legalTo === to),
  );

describe('moveRun', () => {
  test.each(legal)('moves a run from %s to %s', (from, to) => {
    expect(moveRun(from, to)).toEqual(ok(to));
  });

  test.each(illegal)('refuses to move a run from %s to %s', (from, to) => {
    expect(moveRun(from, to)).toMatchObject({
      ok: false,
      error: { code: 'error_engine_move_refused', kind: 'conflict' },
    });
  });

  test('has a row for every state and nothing else', () => {
    expect(Object.keys(runMoves).toSorted()).toEqual([...runStatuses].toSorted());
  });

  test('refuses an illegal move at compile time', () => {
    expectTypeOf<RunMoveTo<'succeeded'>>().toBeNever();
    expectTypeOf<{ readonly from: 'succeeded'; readonly to: 'running' }>().not.toExtend<
      RunMove<'succeeded'>
    >();
    expectTypeOf<{ readonly from: 'pending'; readonly to: 'running' }>().not.toExtend<
      RunMove<'pending'>
    >();
    expectTypeOf<{ readonly from: 'pending'; readonly to: 'claimed' }>().toExtend<
      RunMove<'pending'>
    >();
  });
});

describe('eventTypes', () => {
  test('lists 26 distinct journal event types', () => {
    expect(new Set(eventTypes).size).toBe(26);
    expect(eventTypes.length).toBe(26);
  });
});
