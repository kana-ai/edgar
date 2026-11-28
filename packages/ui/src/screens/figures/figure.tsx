import { cn } from '#ui/styling/index';
import { type FigureName, SHAPES, type ShapeLook } from './shapes';

/** The Hairline palette: plate under the lines, then four line weights, each with its dark twin. */
const LOOK = {
  '': 'fill-panel stroke-[#c3c3c9] dark:stroke-[#3e3e44]',
  nf: 'fill-none stroke-[#c3c3c9] dark:stroke-[#3e3e44]',
  sil: 'fill-panel stroke-[#a4a4ac] dark:stroke-[#5b5d64]',
  lo: 'fill-panel stroke-[#e0e0e4] dark:stroke-[#29292d]',
  'sil hi': 'fill-panel stroke-[#232327] dark:stroke-[#d0d6e0]',
  'nf lo': 'fill-none stroke-[#e0e0e4] dark:stroke-[#29292d]',
  'nf sil': 'fill-none stroke-[#a4a4ac] dark:stroke-[#5b5d64]',
} as const satisfies Record<ShapeLook, string>;

export type FigureProps = {
  name: FigureName;
  /** What the drawing shows, for screen readers. */
  label: string;
  className?: string | undefined;
};

/** A Hairline figure for empty, failed and not-found states. */
export const Figure = ({ name, label, className }: FigureProps) => (
  <svg
    viewBox="0 0 400 320"
    role="img"
    aria-label={label}
    className={cn('block aspect-[5/4] w-full', className)}
  >
    {SHAPES[name].map(([look, d], i) => (
      <path
        /* The shapes are a fixed drawing; their order is their identity. */
        key={i}
        d={d}
        className={cn(
          LOOK[look],
          'stroke-[0.9] [stroke-linecap:round] [stroke-linejoin:round] [vector-effect:non-scaling-stroke]',
        )}
      />
    ))}
  </svg>
);
