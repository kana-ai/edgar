import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Watches an element's width, so a screen can drop columns when a panel opens or the window narrows.
 * @returns The ref to put on the element, and its content width, measured before the first paint; infinite where nothing measures, as on the server.
 */
export const useWidth = () => {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    const style = getComputedStyle(element);
    setWidth(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [box, width] as const;
};

/** How much room a screen's body has: every column, its side columns dropped, or a phone's few. */
export type Fit = 'wide' | 'narrow' | 'phone';

/** Below this a table drops its side columns, as when a panel is open or the window is narrow. */
const NARROW_PX = 1000;
/** Below this a table keeps only a phone's few columns. */
const PHONE_PX = 560;

/**
 * Picks a body's fit by its own width, not the window's, so a side panel narrows it too.
 * @param width The body's width.
 * @returns The fit.
 */
const fitOf = (width: number): Fit => {
  if (width < PHONE_PX) return 'phone';
  return width < NARROW_PX ? 'narrow' : 'wide';
};

/**
 * Watches an element's width and names how much room it gives.
 * @returns The ref to put on the element, and its fit; wide until the first measure.
 */
export const useFit = () => {
  const [box, width] = useWidth();
  return [box, fitOf(width)] as const;
};
