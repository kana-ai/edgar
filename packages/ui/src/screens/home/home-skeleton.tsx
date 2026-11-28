import { Skeleton } from '#ui/screens/frame/index';

const Rows = ({ widths }: { widths: readonly number[] }) => (
  <>
    {widths.map((width) => (
      <div key={width} className="flex h-10 items-center gap-3 px-3">
        <Skeleton width={14} className="h-3.5 rounded-full" />
        <Skeleton width={56} />
        <Skeleton width={width} />
        <span className="flex-1" />
        <Skeleton width={60} />
        <Skeleton width={40} />
        <Skeleton width={28} />
      </div>
    ))}
  </>
);

/** Rows in the real row shape while Home loads; no figure, no spinner. */
export const HomeSkeleton = () => (
  <output
    aria-busy="true"
    aria-label="Loading runs"
    className="block min-h-0 flex-1 overflow-hidden px-2 pb-6"
  >
    <div className="mt-2 flex h-8 items-center px-2">
      <Skeleton width={110} />
    </div>
    <Rows widths={[220, 180, 250]} />
    <div className="mt-2 flex h-8 items-center px-2">
      <Skeleton width={70} />
    </div>
    <Rows widths={[200, 240, 160, 210]} />
  </output>
);
