import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { PropertyList, type ShownState, StatusIcon, Ticket } from '#ui/data-display/index';
import { ArrowUpRight01Icon, Cancel01Icon, CheckmarkCircle02Icon, Icon } from '#ui/icon/index';
import { Tab, TabList, TabPanel, Tabs } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import { SIDE_PANEL } from '#ui/surfaces/index';
import { type Happened, HappenedList } from './happened-list';
import { type StageProgress, StageList } from './stage-list';

/** One run as the Home and question panels show it. */
export type RunSummary = {
  readonly key: string;
  readonly ticket: string;
  /** Where the ticket opens in its tracker, in a new tab. */
  readonly ticketHref?: string | undefined;
  readonly title: string;
  readonly goal: string;
  readonly status: { readonly state: ShownState; readonly label: string; readonly stage: string };
  readonly startedBy: string;
  readonly started: string;
  /** The estimated cost; left out for a person who may not see costs. */
  readonly cost?: string | undefined;
  readonly stages: StageProgress;
  readonly happened: readonly Happened[];
  readonly decided?: { readonly question: string; readonly answer: string } | undefined;
};

export type SummaryPanelProps = {
  summary: RunSummary;
  /** What the run needs from you; it gets its own tab, open first. */
  need?: ReactNode | undefined;
  onOpenRun: () => void;
  /** Leave it out where the panel cannot close, as beside a question. */
  onClose?: (() => void) | undefined;
};

const PANEL = 'flex flex-col gap-5 pt-4';

const Details = ({ summary }: { summary: RunSummary }) => (
  <TabPanel value="details" className={PANEL}>
    <p className="m-0 text-body text-text">{summary.goal}</p>
    <PropertyList
      items={[
        {
          label: 'Status',
          value: (
            <>
              <StatusIcon state={summary.status.state} />
              {summary.status.label}
              <span className="text-meta text-muted">{summary.status.stage}</span>
            </>
          ),
        },
        { label: 'Started by', value: summary.startedBy },
        { label: 'Started', value: summary.started },
        ...(summary.cost === undefined ? [] : [{ label: 'Est. cost', value: summary.cost }]),
      ]}
    />
    <StageList progress={summary.stages} />
  </TabPanel>
);

const History = ({ summary }: { summary: RunSummary }) => (
  <TabPanel value="history" className={PANEL}>
    <HappenedList items={summary.happened} />
    {summary.decided === undefined ? null : (
      <div>
        <h3 className="m-0 mb-1.5 text-meta font-medium text-muted">Decided</h3>
        <div className="flex gap-2.5 rounded-[10px] bg-wash px-3 py-2.5">
          <Icon icon={CheckmarkCircle02Icon} size={14} className="mt-[3px] text-ok" />
          <p className="m-0 text-body text-ink">
            {summary.decided.question}
            <span className="block text-meta text-muted">{summary.decided.answer}</span>
          </p>
        </div>
      </div>
    )}
  </TabPanel>
);

const Header = ({ summary, onOpenRun, onClose }: Omit<SummaryPanelProps, 'need'>) => (
  <header className="flex h-12 shrink-0 items-center gap-1.5 ps-4 pe-2">
    <Ticket id={summary.ticket} href={summary.ticketHref} className="shrink-0" />
    <h2 className="m-0 min-w-0 flex-1 truncate text-body font-medium text-ink">{summary.title}</h2>
    <Button
      variant="quiet"
      iconOnly={{ label: 'Open run' }}
      startIcon={<Icon icon={ArrowUpRight01Icon} className="text-muted" />}
      onClick={onOpenRun}
    />
    {onClose === undefined ? null : (
      <Button
        variant="quiet"
        iconOnly={{ label: 'Close details' }}
        startIcon={<Icon icon={Cancel01Icon} className="text-muted" />}
        onClick={onClose}
      />
    )}
  </header>
);

/** The run beside Home or a question, in tabs so it never runs long: what it needs from you first when it waits, then its details, then its history. Where the page is too narrow for both, it covers the page when it can be closed and steps aside when it cannot. */
export const SummaryPanel = ({ summary, need, onOpenRun, onClose }: SummaryPanelProps) => {
  const history = summary.happened.length + (summary.decided === undefined ? 0 : 1);
  return (
    <aside
      aria-label="Run details"
      className={cn(SIDE_PANEL, onClose === undefined && '@max-xl:hidden')}
    >
      <Header summary={summary} onOpenRun={onOpenRun} onClose={onClose} />
      <Tabs
        key={summary.key}
        defaultValue={need === undefined ? 'details' : 'need'}
        className="min-h-0 flex-1"
      >
        <TabList label="Run details views" className="shrink-0 px-2.5">
          {need === undefined ? null : <Tab value="need">Needs you</Tab>}
          <Tab value="details">Details</Tab>
          <Tab value="history" count={history === 0 ? undefined : history}>
            History
          </Tab>
        </TabList>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {need === undefined ? null : (
            <TabPanel value="need" className={PANEL}>
              {need}
            </TabPanel>
          )}
          <Details summary={summary} />
          <History summary={summary} />
        </div>
      </Tabs>
    </aside>
  );
};
