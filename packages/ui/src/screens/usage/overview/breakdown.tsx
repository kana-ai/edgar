import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { DaysTable } from '#ui/screens/usage/tables/days-table';
import { ModelsTable } from '#ui/screens/usage/tables/models-table';
import { RunsCostTable } from '#ui/screens/usage/tables/runs-table';
import { StagesTable } from '#ui/screens/usage/tables/stages-table';
import type { UsageData, UsagePanel, UsageTab } from '#ui/screens/usage/types';

const TAB_LABELS = {
  run: 'By run',
  stage: 'By stage',
  model: 'By model',
  day: 'By day',
} as const satisfies Record<UsageTab, string>;

const isTab = (value: string): value is UsageTab =>
  value === 'run' || value === 'stage' || value === 'model' || value === 'day';

export type BreakdownTabsProps = {
  tab: UsageTab;
  /** Muted text on the right, e.g. "Top 8 of 214 runs"; empty while loading. */
  meta: string;
  onTabChange: (tab: UsageTab) => void;
};

export const BreakdownTabs = ({ tab, meta, onTabChange }: BreakdownTabsProps) => (
  <Tabs
    value={tab}
    onValueChange={(next) => {
      if (isTab(next)) onTabChange(next);
    }}
    className="-ms-2 mb-1.5 flex-row items-center"
  >
    <TabList label="Break spend down">
      {(['run', 'stage', 'model', 'day'] as const).map((t) => (
        <Tab key={t} value={t}>
          {TAB_LABELS[t]}
        </Tab>
      ))}
    </TabList>
    {meta === '' ? null : (
      <span className="ms-auto text-meta whitespace-nowrap text-muted">{meta}</span>
    )}
  </Tabs>
);

export type BreakdownProps = {
  data: UsageData;
  tab: UsageTab;
  panel?: UsagePanel | undefined;
  /** Drops the side columns, as when a panel is open or the window is narrow. */
  narrow: boolean;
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
  narrow,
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
            narrow={narrow}
            todayCents={data.budget.todayCents}
            todayEstimateCents={data.budget.todayEstimateCents}
            selectedTicket={panel?.kind === 'run' ? panel.ticket : undefined}
            onOpenRun={onOpenRun}
            onRunsPage={onRunsPage}
          />
        );
      case 'stage':
        return <StagesTable rows={data.stages} totalCents={data.totalCents} narrow={narrow} />;
      case 'model':
        return <ModelsTable rows={data.models} />;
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
      <BreakdownTabs tab={tab} meta={data.meta[tab]} onTabChange={onTabChange} />
      <div className="-mx-2.5">{table()}</div>
    </div>
  );
};
