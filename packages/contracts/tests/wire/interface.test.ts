import { describe, expectTypeOf, it } from 'bun:test';
import type { RunState as ShownRunState } from '@edgar/ui/data-display';
import type { RunState } from '../../src/index';

describe('wire types and the interface', () => {
  it('uses the same run states as the interface', () => {
    expectTypeOf<RunState>().toEqualTypeOf<ShownRunState>();
  });
});
