import { Skeleton } from '#ui/screens/frame/index';

const WIDTHS = [300, 240, 280, 220, 260, 200];

/** Errors while they load, in the list's own shape: the filters, then the rows. */
export const ErrorsSkeleton = () => (
  <output
    aria-busy="true"
    aria-label="Loading errors"
    className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-6 pt-3 max-md:px-4"
  >
    <div className="flex gap-2">
      <Skeleton width={84} />
      <Skeleton width={84} />
    </div>
    {WIDTHS.map((width) => (
      <div key={width} className="flex flex-col gap-2 py-1.5">
        <Skeleton width={width} />
        <Skeleton width={140} />
      </div>
    ))}
  </output>
);
