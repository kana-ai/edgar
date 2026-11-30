import { describe, expect, expectTypeOf, test } from 'bun:test';
import { gatesFor, humanGates, type Approvals, type PolicyGate } from '../../src/policy/gates';

describe('gatesFor', () => {
  test("always holds the four human gates, whatever a project's [approvals] add", () => {
    const sections: readonly Approvals[] = [{ add: [] }, { add: ['open_pr', 'push_branch'] }];
    expect(
      sections.map((approvals) => humanGates.every((gate) => gatesFor(approvals).has(gate))),
    ).toEqual([true, true]);
    const expected: readonly PolicyGate[] = [...humanGates, 'open_pr'];
    expect([...gatesFor({ add: ['open_pr'] })].toSorted()).toEqual(expected.toSorted());
  });

  test('[approvals] has no field that removes a gate', () => {
    expectTypeOf<keyof Approvals>().toEqualTypeOf<'add'>();
  });
});
