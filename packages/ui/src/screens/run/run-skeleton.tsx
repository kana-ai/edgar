import { Skeleton } from '#ui/screens/frame/index';

const LABELS = [90, 160, 130];
const BARS = [14, 9, 20];

/** Skeletons in the run page's own shape. */
export const RunSkeleton = () => (
  <output
    aria-busy="true"
    aria-label="Loading the run"
    className="flex min-h-0 flex-1 flex-col gap-4.5 overflow-hidden px-6 pt-3 pb-6"
  >
    <div className="flex flex-col gap-2.5">
      <Skeleton width={260} />
      <Skeleton width={340} className="h-5.5" />
    </div>
    <div className="grid grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="flex flex-col gap-2 border-s border-line px-4 py-0.5 first:border-s-0 first:ps-0"
        >
          <Skeleton width={48} />
          <Skeleton width={72} className="h-3.5" />
        </div>
      ))}
    </div>
    <div className="flex flex-col">
      {Array.from({ length: 10 }, (_, i) => (
        <div
          key={i}
          className="grid h-8 grid-cols-[240px_minmax(0,1fr)] items-center gap-x-3 px-2.5"
        >
          <span className={`flex items-center gap-2 ${i % 3 === 0 ? '' : 'ps-4.5'}`}>
            <Skeleton width={18} className="h-4.5 rounded-[5px]" />
            <Skeleton width={LABELS[i % 3] ?? 120} />
          </span>
          <span className="relative h-8">
            <Skeleton
              width={0}
              className="absolute top-2.25 h-3.5"
              style={{ left: `${i * 6}%`, width: `${BARS[i % 3] ?? 10}%` }}
            />
          </span>
        </div>
      ))}
    </div>
  </output>
);
