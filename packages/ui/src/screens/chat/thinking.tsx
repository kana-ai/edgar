import { useEffect, useRef } from 'react';

/**
 * "Thinking", with a light band sweeping through the letters while Edgar works on an answer; the text stands still when motion is reduced.
 * @returns The working line.
 */
export const Thinking = () => {
  const label = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = label.current;
    if (element === null || typeof element.animate !== 'function') return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const sweep = element.animate(
      [{ backgroundPosition: '100% 0' }, { backgroundPosition: '0% 0' }],
      { duration: 2000, iterations: Number.POSITIVE_INFINITY, easing: 'linear' },
    );
    return () => {
      sweep.cancel();
    };
  }, []);
  return (
    <output className="flex h-6 items-center self-start text-body">
      <span
        ref={label}
        className="bg-[linear-gradient(90deg,var(--edgar-muted)_0%,var(--edgar-muted)_40%,var(--edgar-ink)_50%,var(--edgar-muted)_60%,var(--edgar-muted)_100%)] bg-size-[300%_100%] bg-position-[100%_0] bg-clip-text text-transparent"
      >
        Thinking
      </span>
    </output>
  );
};
