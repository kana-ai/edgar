import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

/** What a step is (model, tool, stage) or how it ended (bad, wait, todo). */
export type TileTone = 'model' | 'tool' | 'stage' | 'bad' | 'wait' | 'todo';

const TONES = {
  model: 'bg-model text-model-ink',
  tool: 'bg-tool text-tool-ink',
  stage: 'bg-stage text-ink',
  bad: 'bg-bad-soft text-bad',
  wait: 'bg-wait-soft text-wait',
  todo: 'text-muted ring-1 ring-line ring-inset',
} as const satisfies Record<TileTone, string>;

export type KindTileProps = {
  tone: TileTone;
  /** A 14px icon or a stage number. */
  children: ReactNode;
  className?: string | undefined;
};

/** The 18px rounded square in front of a timeline, transcript or file row. */
export const KindTile = ({ tone, children, className }: KindTileProps) => (
  <span
    aria-hidden="true"
    className={cn(
      'inline-flex size-4.5 shrink-0 items-center justify-center rounded-chip text-[11px] leading-none font-medium tabular-nums [&_svg]:size-3',
      TONES[tone],
      className,
    )}
  >
    {children}
  </span>
);
