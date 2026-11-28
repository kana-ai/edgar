import { describe, expect, expectTypeOf, test } from 'bun:test';
import { gatesFor, humanGates, type ApprovalPolicy } from '../../src/policy/gates';

describe('gatesFor', () => {
  test('always holds the four human gates, whatever the policies say', () => {
    const cases = [[], [{ name: 'empty', add: [] }], [{ name: 'pr', add: ['open_pr'] }]] as const;
    const holdsAll = cases.map((policies) =>
      humanGates.every((gate) => gatesFor(policies).has(gate)),
    );
    expect(holdsAll).toEqual([true, true, true]);
    expect(gatesFor([{ name: 'pr', add: ['open_pr'] }]).has('open_pr')).toBe(true);
  });

  test('a policy has no field that removes a gate', () => {
    expectTypeOf<keyof ApprovalPolicy>().toEqualTypeOf<'name' | 'add'>();
  });
});
