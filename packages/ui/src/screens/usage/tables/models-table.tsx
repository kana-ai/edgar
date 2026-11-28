import { usePaged } from '#ui/navigation/index';
import { type Column, formatCents, Table } from '#ui/data-display/index';
import type { ModelCost } from '#ui/screens/usage/types';
import { Foot, MUTED, maxOf, Share } from './cells';

export const ModelsTable = ({ rows }: { rows: readonly ModelCost[] }) => {
  const max = maxOf(rows);
  const columns: readonly Column<ModelCost>[] = [
    {
      id: 'model',
      header: 'Model',
      width: '160px',
      cell: (r) => <span className="font-medium">{r.name}</span>,
    },
    {
      id: 'runtime',
      header: 'Runtime',
      width: '140px',
      cell: (r) => <span className={MUTED}>{r.runtime}</span>,
    },
    { id: 'for', header: 'Used for', cell: (r) => <span className={MUTED}>{r.usedFor}</span> },
    { id: 'in', header: 'Tokens in', width: '104px', align: 'end', cell: (r) => r.tokensIn },
    { id: 'out', header: 'Tokens out', width: '104px', align: 'end', cell: (r) => r.tokensOut },
    {
      id: 'per',
      header: 'Per run',
      width: '96px',
      align: 'end',
      cell: (r) => <span className={MUTED}>{r.perRun}</span>,
    },
    {
      id: 'share',
      header: 'Share',
      width: '132px',
      cell: (r) => <Share cents={r.cents} max={max} />,
    },
    { id: 'cost', header: 'Cost', width: '100px', align: 'end', cell: (r) => formatCents(r.cents) },
  ];
  const [shown, pager] = usePaged(rows, rows.length === 1 ? 'model' : 'models', 'ps-2.5 pe-0');
  return (
    <>
      <Table label="Spend by model" columns={columns} rows={shown} rowKey={(r) => r.name} />
      {pager}
      <Foot>
        Priced from the provider’s rate in edgar.toml at the time of each call; the ledger keeps
        tokens and rate, so a price change never rewrites the past
      </Foot>
    </>
  );
};
