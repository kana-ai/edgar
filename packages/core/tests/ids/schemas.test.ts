import { describe, expect, expectTypeOf, test } from 'bun:test';
import {
  callKey,
  epoch,
  leaseToken,
  memberId,
  microUsd,
  projectId,
  runId,
  stepId,
  workerId,
  type RunId,
  type StepId,
} from '../../src/ids/schemas';

const uuid = '0193a5b0-7c1e-7d3a-9f00-2b6c8e4d1a55';

const cases = [
  { name: 'runId', schema: runId, good: uuid, bad: 'run-1' },
  { name: 'stepId', schema: stepId, good: uuid, bad: '' },
  { name: 'projectId', schema: projectId, good: uuid, bad: 42 },
  { name: 'memberId', schema: memberId, good: uuid, bad: null },
  { name: 'workerId', schema: workerId, good: uuid, bad: `${uuid}x` },
  { name: 'epoch', schema: epoch, good: 3, bad: -1 },
  { name: 'epoch above integer', schema: epoch, good: 2_147_483_647, bad: 2_147_483_648 },
  { name: 'leaseToken', schema: leaseToken, good: 'a'.repeat(43), bad: 'a'.repeat(44) },
  { name: 'callKey', schema: callKey, good: 'run/step/1', bad: 'has space' },
  { name: 'microUsd', schema: microUsd, good: 1_500_000, bad: 1.5 },
  { name: 'microUsd unsafe', schema: microUsd, good: 0, bad: Number.MAX_SAFE_INTEGER + 1 },
] as const;

describe('id schemas', () => {
  test.each(cases)('$name takes a good value and refuses a bad one', ({ schema, good, bad }) => {
    expect(schema.safeParse(good)).toMatchObject({ success: true, data: good });
    expect(schema.safeParse(bad).success).toBe(false);
  });

  test('keeps sibling ids apart at compile time', () => {
    expectTypeOf<RunId>().not.toEqualTypeOf<StepId>();
    expectTypeOf<string>().not.toExtend<RunId>();
    expectTypeOf(runId.parse(uuid)).toEqualTypeOf<RunId>();
  });
});
