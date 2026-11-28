import { useState } from 'react';
import { Button } from '#ui/button/index';
import { formatCents } from '#ui/data-display/index';
import { Download04Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Dialog } from '#ui/surfaces/index';
import type { ExportFacts } from './types';

export type ExportGrain = 'stage' | 'day';

export type ExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  facts: ExportFacts;
  /** What the page shows, and the estimate the file leaves out. */
  pageCents: number;
  estimateCents: number;
  onExport: (grain: ExportGrain) => void;
};

const NUMBER = new Intl.NumberFormat('en-US');

/** The ledger's own rows, so the file's total matches the page less what is still an estimate. */
export const ExportDialog = ({
  open,
  onOpenChange,
  facts,
  pageCents,
  estimateCents,
  onExport,
}: ExportDialogProps) => {
  const [grain, setGrain] = useState<ExportGrain>('stage');
  const choices = [
    [
      'stage',
      'One row per stage of a run',
      `${NUMBER.format(facts.stageRows)} rows · the finest detail`,
    ],
    ['day', 'One row per day', `${facts.dayRows} rows · for a spreadsheet chart`],
  ] as const satisfies readonly (readonly [ExportGrain, string, string])[];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Popup className="w-115">
        <Dialog.Title>Export usage as CSV</Dialog.Title>
        <Dialog.Body>
          <Dialog.Description>
            {`${facts.period}. The file has the ledger’s own rows, one source with this page.`}
          </Dialog.Description>
          <fieldset className="m-0 flex flex-col border-0 p-0">
            <legend className="sr-only">Rows</legend>
            {choices.map(([value, title, help]) => (
              <label
                key={value}
                className={cn(
                  'grid cursor-pointer grid-cols-[16px_1fr] items-start gap-x-2.5 rounded-[8px] px-2.5 py-2',
                  grain === value && 'bg-wash',
                )}
              >
                <input
                  type="radio"
                  name="export-grain"
                  value={value}
                  checked={grain === value}
                  onChange={() => {
                    setGrain(value);
                  }}
                  className="mt-0.75 size-3.5 cursor-pointer accent-ink"
                />
                <b className="text-body font-medium text-ink">{title}</b>
                <small className="col-start-2 text-meta text-muted">{help}</small>
              </label>
            ))}
          </fieldset>
          <div>
            <p className="m-0 text-meta font-medium text-ink">Columns</p>
            <p className="m-0 font-mono text-meta leading-[18px] text-text">{facts.columns}</p>
          </div>
          <p className="m-0 text-muted">
            {`${facts.liveStages} stages still working are left out until they settle, so the file totals ${formatCents(pageCents - estimateCents)}: this page’s ${formatCents(pageCents)} less ${formatCents(estimateCents)} estimated.`}
          </p>
        </Dialog.Body>
        <Dialog.Footer className="justify-end">
          <Dialog.Close render={<Button variant="secondary" />}>Cancel</Dialog.Close>
          <Button
            variant="primary"
            startIcon={<Icon icon={Download04Icon} size={14} />}
            onClick={() => {
              onExport(grain);
              onOpenChange(false);
            }}
          >
            {`Download ${facts.file}`}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
};
