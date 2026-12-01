import type { Column } from '#ui/data-display/index';
import { TriageChip } from '#ui/screens/integrations/marks';
import type { FeedItem } from '#ui/screens/integrations/types';

const MUTED = 'text-meta text-muted';

/** When an item came in, what it was, what came of it, and its run. */
export const FEED_COLUMNS: readonly Column<FeedItem>[] = [
  {
    id: 'in',
    header: 'Came in',
    width: '68px',
    cell: (r) => <span className={MUTED}>{r.cameIn}</span>,
  },
  {
    id: 'item',
    header: 'Item',
    primary: true,
    cell: (r) => (
      <span className="block py-1.5">
        <span className="block truncate text-body text-ink">{r.title}</span>
        <span className="block truncate text-meta text-muted">{r.sub}</span>
      </span>
    ),
  },
  {
    id: 'triage',
    header: 'What came of it',
    width: '178px',
    cell: (r) => <TriageChip triage={r.triage} />,
  },
  {
    id: 'result',
    header: 'Run',
    width: '160px',
    cell: (r) => <span className={MUTED}>{r.result}</span>,
  },
];
