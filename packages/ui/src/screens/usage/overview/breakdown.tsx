import type { Fit } from '#ui/screens/frame/index';
import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { DaysTable } from '#ui/screens/usage/tables/days-table';
import { ModelsTable } from '#ui/screens/usage/tables/models-table';
import { RunsCostTable } from '#ui/screens/usage/tables/runs-table';
import { StagesTable } from '#ui/screens/usage/tables/stages-table';
import type { UsageData, UsagePanel, UsageTab } from '#ui/screens/usage/types';

const TAB_LABELS = {
  run: 'Runs',
  day: 'Days',
  stage: 'By stage',
  model: 'Models',
} as const satisfies Record<UsageTab, string>;

const isTab = (value: string): value is UsageTab =>
  value === 'run' || value === 'stage' || value === 'model' || value === 'day';

export type BreakdownTabsProps = {
  tab: UsageTab;
  /** The count beside each tab's name; none while loading. */
  counts?: Readonly<Record<UsageTab, string>> | undefined;
  onTabChange: (tab: UsageTab) => void;
};

export const BreakdownTabs = ({ tab, counts, onTabChange }: BreakdownTabsProps) => (
  <Tabs
    value={tab}
    onValueChange={(next) => {
      if (isTab(next)) onTabChange(next);
    }}
    className="-ms-2 -mt-1 mb-0.5 min-w-0 py-1 flex-row items-center overflow-x-auto [scrollbar-width:none]"
  >
    <TabList label="Break spend down">
      {(['run', 'day', 'stage', 'model'] as const).map((t) => (
        <Tab key={t} value={t} count={counts?.[t]}>
          {TAB_LABELS[t]}
        </Tab>
      ))}
    </TabList>
  </Tabs>
);

export type BreakdownProps = {
  data: UsageData;
  tab: UsageTab;
  panel?: UsagePanel | undefined;
  /** How much room the tables have: side columns drop when narrow, and a phone keeps a few. */
  fit: Fit;
  onTabChange: (tab: UsageTab) => void;
  onPanel: (panel: UsagePanel) => void;
  onOpenRun: (ticket: string) => void;
  /** Moves to a page of runs, or shows another number per page from the first. */
  onRunsPage: (page: number, size: number) => void;
};

/** The month's spend by run, stage, model or day, one tab at a time. */
export const Breakdown = ({
  data,
  tab,
  panel,
  fit,
  onTabChange,
  onPanel,
  onOpenRun,
  onRunsPage,
}: BreakdownProps) => {
  const table = () => {
    switch (tab) {
      case 'run':
        return (
          <RunsCostTable
            view={data.runs}
            fit={fit}
            todayCents={data.budget.todayCents}
            todayEstimateCents={data.budget.todayEstimateCents}
            selectedTicket={panel?.kind === 'run' ? panel.ticket : undefined}
            onOpenRun={onOpenRun}
            onRunsPage={onRunsPage}
          />
        );
      case 'stage':
        return <StagesTable rows={data.stages} totalCents={data.totalCents} fit={fit} />;
      case 'model':
        return <ModelsTable rows={data.models} fit={fit} />;
      case 'day':
        return (
          <DaysTable
            rows={data.days}
            totalCents={data.totalCents}
            onOpenDay={(key) => {
              onPanel({ kind: 'day', key });
            }}
          />
        );
      default:
        tab satisfies never;
        throw new Error('unreachable');
    }
  };
  return (
    <div className="flex flex-col">
      <BreakdownTabs tab={tab} counts={data.meta} onTabChange={onTabChange} />
      <div className="-mx-2.5">{table()}</div>
    </div>
  );
};
