import { usePaged } from '#ui/navigation/index';
import { type Column, formatCents, Table } from '#ui/data-display/index';
import type { Fit } from '#ui/screens/frame/index';
import type { StageCost } from '#ui/screens/usage/types';
import { Foot, MUTED, maxOf, Share } from './cells';

export const StagesTable = ({
  rows,
  totalCents,
  fit,
}: {
  rows: readonly StageCost[];
  totalCents: number;
  /** How much room the table has: a phone drops the share bar too. */
  fit: Fit;
}) => {
  const max = maxOf(rows);
  const narrow = fit !== 'wide';
  const columns: readonly Column<StageCost>[] = [
    { id: 'stage', header: 'Stage', cell: (r) => r.name },
    ...(narrow
      ? []
      : [
          {
            id: 'on',
            header: 'Runs on',
            width: '160px',
            cell: (r: StageCost) => <span className={MUTED}>{r.runsOn}</span>,
          },
        ]),
    {
      id: 'runs',
      header: 'Runs',
      width: fit === 'phone' ? '64px' : '96px',
      align: 'end',
      cell: (r) => <span className={MUTED}>{r.runs}</span>,
    },
    ...(narrow
      ? []
      : [
          {
            id: 'in',
            header: 'Tokens in',
            width: '110px',
            align: 'end' as const,
            cell: (r: StageCost) => <span className={MUTED}>{r.tokensIn}</span>,
          },
          {
            id: 'out',
            header: 'Tokens out',
            width: '110px',
            align: 'end' as const,
            cell: (r: StageCost) => <span className={MUTED}>{r.tokensOut}</span>,
          },
        ]),
    ...(fit === 'phone'
      ? []
      : [
          {
            id: 'share',
            header: 'Share',
            width: narrow ? '132px' : '162px',
            cell: (r: StageCost) => <Share cents={r.cents} max={max} />,
          },
        ]),
    { id: 'cost', header: 'Cost', width: '100px', align: 'end', cell: (r) => formatCents(r.cents) },
  ];
  const [shown, pager] = usePaged(rows, rows.length === 1 ? 'stage' : 'stages', 'ps-2.5 pe-0');
  return (
    <>
      <Table label="Spend by stage" columns={columns} rows={shown} rowKey={(r) => r.name} />
      {pager}
      <Foot>{`${formatCents(totalCents)} in all, the same ledger as Runs`}</Foot>
    </>
  );
};
