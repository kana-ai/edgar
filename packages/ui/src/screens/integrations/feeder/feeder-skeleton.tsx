import { Skeleton } from '#ui/screens/frame/index';

const WIDTHS = [260, 200, 300, 220, 240];

/** A feeder while it loads, in its own shape: the title, four tiles, then the rows. */
export const FeederSkeleton = () => (
  <output
    aria-busy="true"
    aria-label="Loading the feeder"
    className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden px-6 pt-3 max-md:px-4"
  >
    <div className="flex flex-col gap-2">
      <Skeleton width={180} />
      <Skeleton width={280} />
    </div>
    <div className="grid grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((tile) => (
        <div key={tile} className="flex flex-col gap-2">
          <Skeleton width={96} />
          <Skeleton width={32} />
        </div>
      ))}
    </div>
    {WIDTHS.map((width) => (
      <div key={width} className="flex flex-col gap-2 py-1.5">
        <Skeleton width={width} />
        <Skeleton width={120} />
      </div>
    ))}
  </output>
);
