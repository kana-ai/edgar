import { usePaged } from '#ui/navigation/index';
import { type Column, formatCents, Table } from '#ui/data-display/index';
import type { DayCost } from '#ui/screens/usage/types';
import { Estimate, Foot, maxOf, Share } from './cells';

export const DaysTable = ({
  rows,
  totalCents,
  onOpenDay,
}: {
  rows: readonly DayCost[];
  totalCents: number;
  onOpenDay: (key: string) => void;
}) => {
  const max = maxOf(rows);
  const columns: readonly Column<DayCost>[] = [
    { id: 'day', header: 'Day', primary: true, cell: (r) => r.long },
    {
      id: 'share',
      header: 'Share',
      width: '162px',
      cell: (r) => <Share cents={r.cents} max={max} />,
    },
    {
      id: 'cost',
      header: 'Cost',
      width: '100px',
      align: 'end',
      cell: (r) => (r.estimateCents > 0 ? <Estimate cents={r.cents} /> : formatCents(r.cents)),
    },
  ];
  const [shown, pager] = usePaged(
    rows.toReversed(),
    rows.length === 1 ? 'day' : 'days',
    'ps-2.5 pe-0',
  );
  return (
    <>
      <Table
        label="Spend by day"
        columns={columns}
        rows={shown}
        rowKey={(r) => r.key}
        onSelect={onOpenDay}
      />
      {pager}
      <Foot>{`${formatCents(totalCents)} in all, the same ledger as By run`}</Foot>
    </>
  );
};
