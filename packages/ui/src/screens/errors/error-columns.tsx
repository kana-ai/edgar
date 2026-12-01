import type { Column } from '#ui/data-display/index';
import type { Fit } from '#ui/screens/frame/index';
import { TriageChip } from '#ui/screens/integrations/marks';
import type { ErrorRow } from './types';

const MUTED = 'text-meta text-muted';

const NUMBER = new Intl.NumberFormat('en-US');

const ERROR: Column<ErrorRow> = {
  id: 'error',
  header: 'Error',
  primary: true,
  cell: (r) => (
    <span className="block py-1.5">
      <span className="block truncate text-body text-ink">{r.title}</span>
      <span className="block truncate text-meta text-muted">{r.sub}</span>
    </span>
  ),
};

const SEEN: Column<ErrorRow> = {
  id: 'seen',
  header: 'Seen',
  width: '82px',
  align: 'end',
  cell: (r) => <span className="tabular-nums">{NUMBER.format(r.seen)}</span>,
};

const FIRST: Column<ErrorRow> = {
  id: 'first',
  header: 'First seen',
  width: '120px',
  cell: (r) => <span className={MUTED}>{r.firstSeen}</span>,
};

const LAST: Column<ErrorRow> = {
  id: 'last',
  header: 'Last seen',
  width: '120px',
  cell: (r) => <span className={MUTED}>{r.lastSeen}</span>,
};

/**
 * The Errors columns for the room the body has: the error, how often and when it was seen, and what EDGAR did; a narrow body drops the first sighting, and a phone keeps the error and what EDGAR did.
 * @param fit How much room the body has.
 * @returns The columns.
 */
export const errorColumns = (fit: Fit): readonly Column<ErrorRow>[] => {
  const outcome: Column<ErrorRow> = {
    id: 'triage',
    header: 'What EDGAR did',
    width: fit === 'phone' ? '172px' : '178px',
    cell: (r) => <TriageChip triage={r.triage} />,
  };
  if (fit === 'phone') return [ERROR, outcome];
  return fit === 'narrow' ? [ERROR, SEEN, LAST, outcome] : [ERROR, SEEN, FIRST, LAST, outcome];
};
