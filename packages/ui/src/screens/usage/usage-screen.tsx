import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { WifiDisconnected01Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, ScreenFrame, type ScreenNav, useWidth } from '#ui/screens/frame/index';
import { type ExportGrain, ExportDialog } from './export-dialog';
import { BreakdownTabs } from './overview/breakdown';
import { BudgetRow } from './overview/budget-row';
import { SpendOverview } from './overview/spend-overview';
import { OpenPanel } from './panels/open-panel';
import type { CostLine, UsageData, UsagePanel, UsageTab } from './types';
import { UsageHeader, UsageRange } from './usage-header';
import { UsageSkeleton } from './usage-skeleton';

/** Below this the tables drop their side columns, as when a panel is open or the window is narrow. */
const NARROW_PX = 1000;

export type UsageScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
  /** An Admin gets the way to Settings and the run limit choices. */
  canChangeLimits: boolean;
  usage: Remote<UsageData, 'unavailable'>;
  tab: UsageTab;
  onTabChange: (tab: UsageTab) => void;
  panel?: UsagePanel | undefined;
  onPanel: (panel: UsagePanel | undefined) => void;
  /** The runs of the day open in the panel, read when the day opens. */
  dayRuns?: Remote<readonly CostLine[], 'unavailable'> | undefined;
  exporting: boolean;
  onExportingChange: (open: boolean) => void;
  onExport: (grain: ExportGrain) => void;
  /** When the connection drops: the time the figures are from, e.g. "09:46". */
  lostAt?: string | undefined;
  onReconnect: () => void;
  onRetry: () => void;
  onSetup: () => void;
  /** A run with no panel here opens on its Run page. */
  onOpenRun: (ticket: string) => void;
  /** Moves to a page of runs, or shows another number per page from the first. */
  onRunsPage: (page: number, size: number) => void;
  /** Stops the run at its limit; without it the panel offers no Stop. */
  onStopRun?: ((ticket: string) => void) | undefined;
  /** Raises the run's own limit; without it the panel offers no raise. */
  onAddToRun?: ((ticket: string) => void) | undefined;
  onRaiseLimit: () => void;
};

const Body = ({ props, narrow }: { props: UsageScreenProps; narrow: boolean }) => {
  const { usage } = props;
  const openExport = () => {
    props.onExportingChange(true);
  };
  if (usage.state === 'loading') {
    return (
      <>
        <UsageHeader canExport onExport={openExport} />
        <UsageRange range="This month" meta="Loading" />
        <UsageSkeleton tabs={<BreakdownTabs tab={props.tab} onTabChange={props.onTabChange} />} />
      </>
    );
  }
  if (!usage.result.ok) {
    return (
      <>
        <UsageHeader canExport={false} onExport={openExport} />
        <UsageRange range="This month" meta="" />
        <StatePage
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Usage didn’t load"
          action={<Button onClick={props.onRetry}>Retry</Button>}
        >
          The server didn’t answer. Limits still apply while this page is down; nothing is counted
          twice when it comes back.
        </StatePage>
      </>
    );
  }
  const data = usage.result.value;
  const empty = data.runCount === 0;
  const head = (
    <>
      <UsageHeader canExport={!empty} onExport={openExport} />
      <p className="m-0 shrink-0 ps-6 pe-3 text-meta text-muted">
        Costs are estimates at API list prices. Runs on a Claude or ChatGPT subscription are not
        billed per token.
      </p>
      <UsageRange range={data.range} meta={data.summary} />
    </>
  );
  if (empty) {
    return (
      <>
        {head}
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden px-6 pt-1 pb-5">
          <BudgetRow
            budget={data.budget}
            canChange={props.canChangeLimits}
            runCount={0}
            onOpenRun={props.onOpenRun}
          />
          <StatePage
            figure={<Figure name="plot" label="An empty plot" />}
            title="No spend yet"
            action={<Button onClick={props.onSetup}>Open Integrations</Button>}
          >
            Costs show here from the first run, by run, stage, model and day. The limits above
            already apply.
          </StatePage>
        </div>
      </>
    );
  }
  return (
    <>
      {head}
      <SpendOverview
        data={data}
        tab={props.tab}
        panel={props.panel}
        narrow={narrow}
        canChangeLimits={props.canChangeLimits}
        onTabChange={props.onTabChange}
        onPanel={props.onPanel}
        onOpenRun={props.onOpenRun}
        onRunsPage={props.onRunsPage}
        onRaiseLimit={props.onRaiseLimit}
      />
      <ExportDialog
        open={props.exporting}
        onOpenChange={props.onExportingChange}
        facts={data.export}
        pageCents={data.budget.monthCents}
        estimateCents={data.budget.todayEstimateCents}
        onExport={props.onExport}
      />
    </>
  );
};

/** Budget first, then spend by day against the daily limit, then by run, stage, model or day. */
export const UsageScreen = (props: UsageScreenProps) => {
  const [box, width] = useWidth();
  const narrow = width < NARROW_PX;
  const loaded =
    props.usage.state === 'loaded' && props.usage.result.ok ? props.usage.result.value : undefined;
  return (
    <ScreenFrame
      current="usage"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      notice={
        props.lostAt === undefined
          ? undefined
          : {
              status: 'warning',
              icon: WifiDisconnected01Icon,
              message: (
                <>
                  <b>Connection lost.</b> Retrying in 4 s. Figures are from {props.lostAt} and will
                  catch up.
                </>
              ),
              action: { label: 'Retry now', onClick: props.onReconnect },
            }
      }
      detail={
        loaded === undefined || props.lostAt !== undefined ? undefined : (
          <OpenPanel
            data={loaded}
            panel={props.panel}
            dayRuns={props.dayRuns}
            canManage={props.canChangeLimits}
            onPanel={props.onPanel}
            onStopRun={props.onStopRun}
            onAddToRun={props.onAddToRun}
          />
        )
      }
    >
      <div ref={box} className="flex min-h-0 flex-1 flex-col">
        <Body props={props} narrow={narrow} />
      </div>
    </ScreenFrame>
  );
};
