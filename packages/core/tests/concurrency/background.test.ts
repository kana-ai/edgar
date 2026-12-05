import { describe, expect, test } from 'bun:test';
import { inBackground, isBackground } from '../../src/concurrency/background';

describe('inBackground', () => {
  test('marks the signal it makes as background, and no other signal', () => {
    const parent = new AbortController();
    const quiet = inBackground(parent.signal);
    expect([isBackground(quiet), isBackground(parent.signal)]).toEqual([true, false]);
  });

  test('aborts once any signal it was made from aborts', () => {
    const first = new AbortController();
    const second = new AbortController();
    const quiet = inBackground(first.signal, second.signal);
    second.abort();
    expect(quiet.aborted).toBe(true);
  });
});
