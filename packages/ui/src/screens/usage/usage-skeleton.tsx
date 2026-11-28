import type { ReactNode } from 'react';
import { Skeleton } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';

const BARS = [
  20, 35, 40, 48, 42, 38, 9, 6, 45, 55, 50, 58, 40, 7, 4, 52, 60, 85, 90, 50, 8, 6, 60, 74, 52, 46,
  26,
];
const CELLS = [52, 230, 70, 64, 80, 110, 50];
const ROWS = [1, 2, 3, 4, 5, 6, 7];

/** Skeletons in the page's shape: three meters, the bars, then the real tabs over a table. */
export const UsageSkeleton = ({ tabs }: { tabs: ReactNode }) => (
  <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden px-6 pt-1 pb-5">
    <output aria-busy="true" aria-label="Loading usage" className="flex flex-col gap-5">
      <div>
        <Skeleton width={150} className="mb-2.5" />
        <div className="grid grid-cols-3 gap-x-8">
          {[1, 2, 3].map((meter) => (
            <div key={meter} className="flex flex-col gap-1.5">
              <Skeleton width={60} />
              <Skeleton width={120} className="h-5" />
              <Skeleton width={0} className="h-1" style={{ width: '100%' }} />
              <Skeleton width={180} />
            </div>
          ))}
        </div>
      </div>
      <div>
        <Skeleton width={180} className="mb-3.5" />
        <div className="ms-13 flex h-37.5 items-end gap-1.25">
          {BARS.map((height, i) => (
            <Skeleton
              key={i}
              width={0}
              className="flex-1 rounded-[3px]"
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
      </div>
    </output>
    <div>
      {tabs}
      {ROWS.map((row, i) => (
        <div
          key={row}
          aria-hidden="true"
          className={cn(
            'relative grid h-8.5 grid-cols-[76px_minmax(0,1fr)_104px_104px_116px_120px_84px] items-center gap-x-3',
            i > 0 &&
              'before:absolute before:inset-x-0 before:top-0 before:border-t before:border-dashed before:border-rule',
          )}
        >
          {CELLS.map((width, j) => (
            <Skeleton
              key={width}
              width={width}
              className={j === CELLS.length - 1 ? 'justify-self-end' : undefined}
            />
          ))}
        </div>
      ))}
    </div>
  </div>
);
