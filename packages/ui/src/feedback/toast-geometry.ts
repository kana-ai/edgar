export type Size = { readonly width: number; readonly height: number };

export type Slot = {
  readonly y: number;
  readonly scale: number;
  readonly opacity: number;
  /** Explicit size; undefined until measured, so the pill takes its natural size. */
  readonly size: Size | undefined;
  readonly showContent: boolean;
};

const PILE_VISIBLE = 3;
const PILE_STEP = 10;
const PILE_SHRINK = 0.03;
const PILE_FADE = 0.15;
const FAN_GAP = 8;
const PILL_HEIGHT = 36;

const heightOf = (size: Size | undefined): number => size?.height ?? PILL_HEIGHT;

/** Where the toast at `index` (0 = front) sits, piled behind the front one or fanned out. */
export const slotAt = (
  sizes: readonly (Size | undefined)[],
  index: number,
  open: boolean,
): Slot => {
  const own = sizes[index];
  if (open) {
    const above = sizes.slice(0, index).reduce((sum, size) => sum + heightOf(size), 0);
    return { y: above + FAN_GAP * index, scale: 1, opacity: 1, size: own, showContent: true };
  }
  if (index >= PILE_VISIBLE) {
    return {
      y: PILE_STEP * (PILE_VISIBLE - 1),
      scale: 1,
      opacity: 0,
      size: sizes[0],
      showContent: false,
    };
  }
  return {
    y: PILE_STEP * index,
    scale: 1 - PILE_SHRINK * index,
    opacity: 1 - PILE_FADE * index,
    size: index === 0 ? own : sizes[0],
    showContent: index === 0,
  };
};

/** The box the pile covers, so pointing anywhere at it opens it. */
export const pileBox = (sizes: readonly (Size | undefined)[], open: boolean): Size => {
  if (sizes.length === 0) return { width: 0, height: 0 };
  if (open) {
    return {
      width: Math.max(...sizes.map((size) => size?.width ?? 0)),
      height: sizes.reduce((sum, size) => sum + heightOf(size), 0) + FAN_GAP * (sizes.length - 1),
    };
  }
  const peek = PILE_STEP * Math.min(sizes.length - 1, PILE_VISIBLE - 1);
  return { width: sizes[0]?.width ?? 0, height: heightOf(sizes[0]) + peek };
};

const SWIPE_DISTANCE = 44;
const FLICK_SPEED = 0.38;

/** Distance in px and speed in px/ms, both measured towards the top edge. */
export const swipeDismisses = (distance: number, speed: number): boolean =>
  distance >= SWIPE_DISTANCE || (distance > 0 && speed >= FLICK_SPEED);
