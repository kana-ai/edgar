import { Skeleton } from '#ui/screens/frame/index';

const WIDTHS = [260, 200, 300, 220];

/** Skeleton releases in the list's own shape: a header line, then three cards. */
export const ReleasesSkeleton = ({ releases }: { releases: number }) => (
  <output
    aria-busy="true"
    aria-label="Loading releases"
    className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-2"
  >
    {Array.from({ length: releases }, (_, i) => (
      <div key={i}>
        <div className="flex h-9 items-center gap-2 px-2.5">
          <Skeleton width={56} />
          <Skeleton width={72} />
          <Skeleton width={96} />
        </div>
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex flex-col gap-2 px-2.5 py-3">
            <Skeleton width={WIDTHS[(i + row) % WIDTHS.length] ?? 240} />
            <Skeleton width={360} />
          </div>
        ))}
      </div>
    ))}
  </output>
);
