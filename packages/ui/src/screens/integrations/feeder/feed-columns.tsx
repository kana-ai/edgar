import type { Column } from '#ui/data-display/index';
import type { Fit } from '#ui/screens/frame/index';
import { TriageChip } from '#ui/screens/integrations/marks';
import type { FeedItem } from '#ui/screens/integrations/types';

const MUTED = 'text-meta text-muted';

const CAME_IN: Column<FeedItem> = {
  id: 'in',
  header: 'Came in',
  width: '68px',
  cell: (r) => <span className={MUTED}>{r.cameIn}</span>,
};

const ITEM: Column<FeedItem> = {
  id: 'item',
  header: 'Item',
  primary: true,
  cell: (r) => (
    <span className="block py-1.5">
      <span className="block truncate text-body text-ink">{r.title}</span>
      <span className="block truncate text-meta text-muted">{r.sub}</span>
    </span>
  ),
};

const RESULT: Column<FeedItem> = {
  id: 'result',
  header: 'Run',
  width: '160px',
  cell: (r) => <span className={MUTED}>{r.result}</span>,
};

/**
 * The feeder's columns for the room its body has: when an item came in, what it was, what came of it, and its run; a narrow body drops the run, and a phone keeps the item and what came of it.
 * @param fit How much room the body has.
 * @returns The columns.
 */
export const feedColumns = (fit: Fit): readonly Column<FeedItem>[] => {
  const outcome: Column<FeedItem> = {
    id: 'triage',
    header: 'What came of it',
    width: fit === 'phone' ? '172px' : '178px',
    cell: (r) => <TriageChip triage={r.triage} />,
  };
  if (fit === 'phone') return [ITEM, outcome];
  return fit === 'narrow' ? [CAME_IN, ITEM, outcome] : [CAME_IN, ITEM, outcome, RESULT];
};
