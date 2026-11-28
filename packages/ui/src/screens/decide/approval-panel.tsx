import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon } from '#ui/icon/index';
import { type Happened, HappenedList } from '#ui/screens/summary/index';
import { ApprovalCard, type ApprovalCardProps } from './approval-card';

export type ApprovalPanelProps = ApprovalCardProps & {
  happened: readonly Happened[];
  onClose: () => void;
};

/** The approval beside the run page, with what happened so far under it. */
export const ApprovalPanel = ({ happened, onClose, ...card }: ApprovalPanelProps) => (
  <aside
    aria-label="Approval"
    className="flex w-110 min-h-0 shrink-0 flex-col overflow-hidden rounded-card bg-panel inset-ring inset-ring-line"
  >
    <header className="flex h-12 shrink-0 items-center gap-1.5 ps-4 pe-2">
      <h2 className="m-0 min-w-0 flex-1 truncate text-body font-medium text-ink">
        {card.result === undefined ? 'Needs your approval' : 'Approved'}
      </h2>
      <Button
        variant="quiet"
        iconOnly={{ label: 'Close panel' }}
        startIcon={<Icon icon={Cancel01Icon} className="text-muted" />}
        onClick={onClose}
      />
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-1 pb-6">
      <ApprovalCard {...card} />
      <HappenedList items={happened} />
    </div>
  </aside>
);
