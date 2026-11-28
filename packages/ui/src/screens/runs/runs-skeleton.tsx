import { Skeleton } from '#ui/screens/frame/index';

const WIDTHS = [180, 240, 210, 160, 260, 200];
const HEAD = ['Started', 'Ticket', 'Title', 'Stage', 'Status', 'Started by', 'Took', 'Cost', 'Run'];
const COLS = 'grid-cols-[72px_76px_minmax(0,1fr)_150px_118px_96px_64px_64px_64px]';

/** Skeleton rows in the table's own columns. */
export const RunsSkeleton = ({ rows }: { rows: number }) => (
  <output
    aria-busy="true"
    aria-label="Loading runs"
    className="block min-h-0 flex-1 overflow-hidden px-2"
  >
    <div
      aria-hidden="true"
      className={`grid h-7 items-center gap-x-3 px-2.5 text-label font-medium tracking-[0.5px] text-muted uppercase ${COLS}`}
    >
      {HEAD.map((label) => (
        <span key={label} className={label === 'Took' || label === 'Cost' ? 'text-end' : ''}>
          {label}
        </span>
      ))}
    </div>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className={`grid h-8.5 items-center gap-x-3 px-2.5 ${COLS}`}>
        <Skeleton width={40} />
        <Skeleton width={56} />
        <Skeleton width={WIDTHS[i % WIDTHS.length] ?? 200} />
        <Skeleton width={90} />
        <Skeleton width={64} className="h-5" />
        <Skeleton width={60} />
        <Skeleton width={32} className="justify-self-end" />
        <Skeleton width={36} className="justify-self-end" />
        <Skeleton width={48} />
      </div>
    ))}
  </output>
);
