import type { Column } from '#ui/data-display/index';
import { TriageChip } from '#ui/screens/integrations/marks';
import type { FeedItem } from '#ui/screens/integrations/types';

const MUTED = 'text-meta text-muted';

/** What came in, what triage decided, and what came of it. */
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
    header: 'Triage decided',
    width: '178px',
    cell: (r) => <TriageChip triage={r.triage} />,
  },
  {
    id: 'result',
    header: 'Result',
    width: '160px',
    cell: (r) => <span className={MUTED}>{r.result}</span>,
  },
];
