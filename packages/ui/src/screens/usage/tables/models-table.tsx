import { usePaged } from '#ui/navigation/index';
import { type Column, formatCents, Table } from '#ui/data-display/index';
import type { Fit } from '#ui/screens/frame/index';
import type { ModelCost } from '#ui/screens/usage/types';
import { Foot, MUTED, maxOf, Share } from './cells';

/**
 * The month's spend by model; a narrow table drops the token columns, and a phone keeps the model, its share and its cost.
 * @param props The models and how much room the table has.
 * @returns The table, its pager and its note.
 */
export const ModelsTable = ({ rows, fit }: { rows: readonly ModelCost[]; fit: Fit }) => {
  const max = maxOf(rows);
  const phone = fit === 'phone';
  const columns: readonly Column<ModelCost>[] = [
    {
      id: 'model',
      header: 'Model',
      ...(phone ? {} : { width: '160px' }),
      cell: (r) => <span className="font-medium">{r.name}</span>,
    },
    ...(phone
      ? []
      : [
          {
            id: 'runtime',
            header: 'Runtime',
            width: '140px',
            cell: (r: ModelCost) => <span className={MUTED}>{r.runtime}</span>,
          },
          {
            id: 'for',
            header: 'Used for',
            cell: (r: ModelCost) => <span className={MUTED}>{r.usedFor}</span>,
          },
        ]),
    ...(fit === 'wide'
      ? [
          {
            id: 'in',
            header: 'Tokens in',
            width: '104px',
            align: 'end' as const,
            cell: (r: ModelCost) => r.tokensIn,
          },
          {
            id: 'out',
            header: 'Tokens out',
            width: '104px',
            align: 'end' as const,
            cell: (r: ModelCost) => r.tokensOut,
          },
          {
            id: 'per',
            header: 'Per run',
            width: '96px',
            align: 'end' as const,
            cell: (r: ModelCost) => <span className={MUTED}>{r.perRun}</span>,
          },
        ]
      : []),
    {
      id: 'share',
      header: 'Share',
      width: phone ? '96px' : '132px',
      cell: (r) => <Share cents={r.cents} max={max} />,
    },
    {
      id: 'cost',
      header: 'Cost',
      width: phone ? '80px' : '100px',
      align: 'end',
      cell: (r) => formatCents(r.cents),
    },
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
