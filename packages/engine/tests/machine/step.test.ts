import { describe, expect, expectTypeOf, test } from 'bun:test';
import { ok } from '@edgar/core';
import {
  moveStep,
  stepMoves,
  stepStatuses,
  type StepMoveTo,
  type StepStatus,
} from '../../src/machine/step';

const legal: readonly (readonly [StepStatus, StepStatus])[] = [
  ['pending', 'running'],
  ['pending', 'waiting'],
  ['pending', 'succeeded'],
  ['pending', 'cancelled'],
  ['running', 'succeeded'],
  ['running', 'failed'],
  ['running', 'pending'],
  ['running', 'unknown'],
  ['running', 'cancelled'],
  ['waiting', 'succeeded'],
  ['waiting', 'failed'],
  ['waiting', 'cancelled'],
  ['unknown', 'succeeded'],
  ['unknown', 'pending'],
  ['unknown', 'running'],
  ['unknown', 'failed'],
  ['unknown', 'cancelled'],
];

const illegal = stepStatuses
  .flatMap((from) => stepStatuses.map((to): readonly [StepStatus, StepStatus] => [from, to]))
  .filter(
    ([from, to]) => !legal.some(([legalFrom, legalTo]) => legalFrom === from && legalTo === to),
  );

describe('moveStep', () => {
  test.each(legal)('moves a step from %s to %s', (from, to) => {
    expect(moveStep(from, to)).toEqual(ok(to));
  });

  test.each(illegal)('refuses to move a step from %s to %s', (from, to) => {
    expect(moveStep(from, to)).toMatchObject({
      ok: false,
      error: { code: 'error_engine_move_refused', kind: 'conflict' },
    });
  });

  test('has a row for every state and finished states move nowhere at compile time', () => {
    expect(Object.keys(stepMoves).toSorted()).toEqual([...stepStatuses].toSorted());
    expectTypeOf<StepMoveTo<'failed'>>().toBeNever();
    expectTypeOf<'unknown'>().not.toExtend<StepMoveTo<'pending'>>();
  });
});
