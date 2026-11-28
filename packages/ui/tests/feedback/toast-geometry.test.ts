import { describe, expect, test } from 'bun:test';
import { pileBox, slotAt, swipeDismisses } from '#ui/feedback/toast-geometry';

describe('pile geometry', () => {
  const front = { width: 300, height: 36 };
  const big = { width: 340, height: 74 };
  const sizes = [front, big, big, big];

  test('piled: each 10px lower, 3% smaller, 15% fainter, sized like the front and textless', () => {
    expect(slotAt(sizes, 0, false)).toEqual({
      y: 0,
      scale: 1,
      opacity: 1,
      size: front,
      showContent: true,
    });
    expect(slotAt(sizes, 2, false)).toMatchObject({ y: 20, size: front, showContent: false });
    expect(slotAt(sizes, 2, false).scale).toBeCloseTo(0.94);
    expect(slotAt(sizes, 2, false).opacity).toBeCloseTo(0.7);
    expect(slotAt(sizes, 3, false).opacity).toBe(0);
    expect(pileBox(sizes, false)).toEqual({ width: 300, height: 56 });
  });

  test('fanned: stacked by real heights with 8px gaps', () => {
    expect(slotAt(sizes, 2, true)).toEqual({
      y: 36 + 8 + 74 + 8,
      scale: 1,
      opacity: 1,
      size: big,
      showContent: true,
    });
    expect(pileBox(sizes, true)).toEqual({ width: 340, height: 36 + 74 * 3 + 8 * 3 });
  });

  test('unmeasured toasts count as one 36px pill', () => {
    expect(slotAt([undefined, undefined], 1, true).y).toBe(44);
    expect(pileBox([], true)).toEqual({ width: 0, height: 0 });
  });
});

describe('swipeDismisses', () => {
  test('44px up or a flick dismisses; a slow short drag or a pull down does not', () => {
    expect(swipeDismisses(44, 0.01)).toBe(true);
    expect(swipeDismisses(12, 0.5)).toBe(true);
    expect(swipeDismisses(30, 0.1)).toBe(false);
    expect(swipeDismisses(-60, 2)).toBe(false);
  });
});
