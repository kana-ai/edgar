import { Skeleton } from '#ui/screens/frame/index';

const Card = ({ widths }: { widths: readonly number[] }) => (
  <div className="mt-2">
    {widths.map((width) => (
      <div
        key={width}
        className="relative flex min-h-15 items-center gap-5 py-2.5 not-first:before:absolute not-first:before:start-0 not-first:before:end-0 not-first:before:top-0 not-first:before:border-t not-first:before:border-dashed not-first:before:border-rule"
      >
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton width={width} />
          <Skeleton width={width + 90} className="h-2" />
        </div>
        <Skeleton width={240} className="h-8 rounded-lg" />
      </div>
    ))}
  </div>
);

/** Rows in their own shape while settings load; the section list is already there. */
export const SettingsSkeleton = () => (
  <output aria-busy="true" aria-label="Loading settings" className="block">
    <Skeleton width={120} className="mt-1.5 h-4.5" />
    <Skeleton width={420} className="mt-3" />
    <Skeleton width={90} className="mt-9" />
    <Card widths={[110, 80, 130]} />
    <Skeleton width={110} className="mt-9" />
    <Card widths={[70, 90]} />
  </output>
);
