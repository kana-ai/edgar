import { Skeleton } from '#ui/screens/frame/index';

const GROUPS = [
  [90, [120, 100]],
  [70, [150, 140]],
  [80, [110, 90]],
  [60, [100]],
] as const;

/** Skeleton groups and rows in the list's own shape. */
export const IntegrationsSkeleton = () => (
  <output
    aria-busy="true"
    aria-label="Loading integrations"
    className="block min-h-0 flex-1 overflow-hidden px-2 pb-6"
  >
    {GROUPS.map(([group, rows]) => (
      <div key={group}>
        <div className="flex h-8 items-center px-2">
          <Skeleton width={group} />
        </div>
        {rows.map((width, i) => (
          <div
            key={width}
            className={`relative grid min-h-14 grid-cols-[28px_minmax(0,1fr)_168px_120px_104px] items-center gap-x-3.5 px-3 ${i > 0 ? 'before:absolute before:start-13.5 before:end-3 before:top-0 before:border-t before:border-dashed before:border-rule' : ''}`}
          >
            <Skeleton width={28} className="h-7 rounded-[8px]" />
            <span className="flex flex-col gap-2">
              <Skeleton width={width} />
              <Skeleton width={width + 100} className="h-2" />
            </span>
            <Skeleton width={80} />
            <Skeleton width={70} />
            <span />
          </div>
        ))}
      </div>
    ))}
  </output>
);
