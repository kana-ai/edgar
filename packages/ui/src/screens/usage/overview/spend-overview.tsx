import { BarChart, formatCents } from '#ui/data-display/index';
import type { Fit } from '#ui/screens/frame/index';
import { wholeDollars } from '#ui/screens/usage/budget';
import type { UsageData, UsagePanel, UsageTab } from '#ui/screens/usage/types';
import { Breakdown } from './breakdown';
import { BudgetRow } from './budget-row';
import { NoticeLine } from './notice-line';

export type SpendOverviewProps = {
  data: UsageData;
  tab: UsageTab;
  panel?: UsagePanel | undefined;
  /** How much room the tables have. */
  fit: Fit;
  canChangeLimits: boolean;
  onTabChange: (tab: UsageTab) => void;
  onPanel: (panel: UsagePanel) => void;
  /** A run with no panel here opens on its Run page. */
  onOpenRun: (ticket: string) => void;
  /** Moves to a page of runs, or shows another number per page from the first. */
  onRunsPage: (page: number, size: number) => void;
  onRaiseLimit: () => void;
};

/** Budget first, then spend by day against the daily limit, then the breakdown. */
export const SpendOverview = ({
  data,
  tab,
  panel,
  fit,
  canChangeLimits,
  onTabChange,
  onPanel,
  onOpenRun,
  onRunsPage,
  onRaiseLimit,
}: SpendOverviewProps) => {
  const { budget, chart } = data;
  /* Only the run parked at its own limit has a panel here. */
  const openRun = (ticket: string) => {
    if (data.overrun?.ticket === ticket) onPanel({ kind: 'run', ticket });
    else onOpenRun(ticket);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pt-1 pb-5">
      <BudgetRow
        budget={budget}
        canChange={canChangeLimits}
        runCount={data.runCount}
        onOpenRun={openRun}
      />
      {data.notice === undefined ? null : (
        <NoticeLine
          notice={data.notice}
          heldCount={data.held?.length ?? 0}
          canChangeLimits={canChangeLimits}
          onHeld={() => {
            onPanel({ kind: 'held' });
          }}
          onRaiseLimit={onRaiseLimit}
        />
      )}
      <BarChart
        caption={chart.caption}
        bars={chart.bars}
        axis={chart.axis}
        max={chart.max}
        ticks={chart.ticks}
        slots={chart.slots}
        height={chart.height}
        format={formatCents}
        formatTick={(cents) => `$${cents / 100}`}
        limit={
          chart.limit && budget.dailyLimitCents !== null
            ? {
                value: budget.dailyLimitCents,
                label: `Daily limit ${wholeDollars(budget.dailyLimitCents)}`,
              }
            : undefined
        }
        selectedKey={panel?.kind === 'day' ? panel.key : undefined}
        onSelect={
          chart.drill
            ? (key) => {
                onPanel({ kind: 'day', key });
              }
            : undefined
        }
      />
      <Breakdown
        data={data}
        tab={tab}
        panel={panel}
        fit={fit}
        onTabChange={onTabChange}
        onPanel={onPanel}
        onOpenRun={openRun}
        onRunsPage={onRunsPage}
      />
    </div>
  );
};
