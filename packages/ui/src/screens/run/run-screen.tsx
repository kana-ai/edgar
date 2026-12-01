import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { type Metric, Metrics, Ticket } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Icon, StopCircleIcon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import {
  Crumb,
  HREF,
  PageHeader,
  type Remote,
  ScreenFrame,
  type ScreenNav,
  Skeleton,
} from '#ui/screens/frame/index';
import { StageList } from '#ui/screens/summary/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { RerunDialog, StopDialog } from './run-dialogs';
import { RunHeader } from './run-header';
import { RunSkeleton } from './run-skeleton';
import { type MoreTurns, RunTabs } from './run-tabs';
import { detailOf } from './step-fallback';
import { StepPanel } from './step-panel';
import type { MetaPart, RunMetric, RunPage, RunTab } from './types';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

export type RunScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  /** A wrong or old link loads as not found; the id it asked for is never shown. */
  run: Remote<RunPage, { readonly reason: 'not-found' }>;
  initialTab?: RunTab | undefined;
  initialStep?: string | undefined;
  /** False opens the page with the step panel closed, the timeline at full width. */
  initialPanelOpen?: boolean | undefined;
  /** Takes the step panel's place, e.g. an approval or the ticket's other runs. */
  side?: ReactNode | undefined;
  onStop: (reason: string) => Outcome;
  onRerun: (note: string) => Outcome;
  onRetry: (stage: number) => void;
  onResume: () => void;
  onShare: () => void;
  onCancel: () => void;
  /** Opens the panel that lists every run of this ticket. */
  onHistory: () => void;
  onStepAction: (id: string) => void;
  /** Told when a stage or step is opened, so its model requests can load. */
  onSelectStep?: ((id: string) => void) | undefined;
  onCopy: (text: string) => void;
  onDownloadTranscript: () => void;
  /** Told when Try again is pressed on a tab that did not load. */
  onReload: () => void;
  /** Set while the transcript has later turns than it shows. */
  moreTurns?: MoreTurns | undefined;
  /** Told when a changed file is opened, so lines not fetched yet can load. */
  onOpenFile?: ((path: string) => void) | undefined;
};

const metricOf = (metric: RunMetric): Metric => {
  if ('changes' in metric) {
    return {
      label: metric.label,
      value: (
        <>
          <span className="text-add">{`+${metric.changes.added}`}</span>{' '}
          <span className="text-del">{`−${metric.changes.removed}`}</span>
        </>
      ),
      suffix: `${metric.changes.files} files`,
    };
  }
  return { label: metric.label, value: metric.value, suffix: metric.suffix, tone: metric.tone };
};

/** The run's meta line: its ticket, when it has one, where the ticket opens, and the parts after it. */
type MetaProps = { ticket: string; ticketHref: string | undefined; parts: readonly MetaPart[] };

const Meta = ({ ticket, ticketHref, parts }: MetaProps) => (
  <p className="m-0 text-meta text-muted">
    {ticket === '' ? null : (
      <Ticket id={ticket} href={ticketHref} className="font-sans font-medium text-text" />
    )}
    {parts.map((part, index) => {
      const gap = ticket === '' && index === 0 ? '' : ' · ';
      return typeof part === 'string' ? (
        `${gap}${part}`
      ) : (
        <span key={part.href}>
          {gap}
          <a
            href={part.href}
            {...(part.external === true ? { target: '_blank', rel: 'noreferrer' } : {})}
            className="text-ink underline outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {part.text}
          </a>
        </span>
      );
    })}
  </p>
);

const NotFound = ({ nav }: { nav: ScreenNav }) => (
  <>
    <PageHeader>
      <Crumb parent="Runs" parentHref={HREF.runs} current="Not found" />
    </PageHeader>
    <StatePage
      figure={<Figure name="query" label="A query that found nothing" />}
      title="No such run"
      action={
        <Button
          onClick={() => {
            nav.onNavigate(HREF.runs);
          }}
        >
          Open Runs
        </Button>
      }
    >
      It may have been removed, or the link has a typo.
    </StatePage>
  </>
);

const Loading = () => (
  <>
    <PageHeader
      end={
        <Button disabled startIcon={<Icon icon={StopCircleIcon} size={14} />}>
          Stop
        </Button>
      }
    >
      <span className="text-body text-muted">Runs</span>
      <span className="px-0.5 text-body text-faint" aria-hidden="true">
        /
      </span>
      <Skeleton width={180} />
    </PageHeader>
    <RunSkeleton />
  </>
);

/** One run: its stages on one time axis, a step in the side panel, and what you can do with it. */
export const RunScreen = (props: RunScreenProps) => {
  const { run, nav, side } = props;
  const page = run.state === 'loaded' && run.result.ok ? run.result.value : undefined;
  const [tab, setTab] = useState<RunTab>(props.initialTab ?? 'timeline');
  const [step, setStep] = useState(props.initialStep);
  const [panelOpen, setPanelOpen] = useState(props.initialPanelOpen ?? true);
  const [file, setFile] = useState<string | undefined>(undefined);
  const [dialog, setDialog] = useState<'stop' | 'rerun' | undefined>(undefined);

  const detail = page === undefined ? undefined : detailOf(page, step);
  const panel =
    side ??
    (detail === undefined ? undefined : (
      <StepPanel
        open={panelOpen}
        step={detail}
        onClose={() => {
          setPanelOpen(false);
        }}
        onCopy={props.onCopy}
        onAction={props.onStepAction}
      />
    ));

  const body = (): ReactNode => {
    if (run.state === 'loading') return <Loading />;
    if (!run.result.ok) return <NotFound nav={nav} />;
    const p = run.result.value;
    return (
      <>
        <RunHeader
          run={p}
          on={{
            ...props,
            onStop: () => {
              setDialog('stop');
            },
            onRerun: () => {
              setDialog('rerun');
            },
          }}
          onOpenPanel={
            side === undefined &&
            tab === 'timeline' &&
            p.queue === undefined &&
            (!panelOpen || detail === undefined)
              ? () => {
                  setPanelOpen(true);
                  if (detail === undefined) setStep(p.stages.at(-1)?.id);
                }
              : undefined
          }
        />
        <div className="flex min-h-0 flex-1 flex-col gap-4.5 px-6 pt-3 pb-6">
          <div>
            <Meta ticket={p.ticket} ticketHref={p.ticketHref} parts={p.meta} />
            <h1 className="m-0 mt-1 text-[22px] leading-[30px] font-medium tracking-[-0.02em] text-ink">
              {p.title}
            </h1>
          </div>
          <Metrics items={p.metrics.map(metricOf)} />
          {p.queue === undefined ? (
            <RunTabs
              run={p}
              tab={tab}
              onTabChange={setTab}
              selectedStep={step}
              onSelectStep={(id) => {
                setStep(id);
                setPanelOpen(true);
                props.onSelectStep?.(id);
              }}
              selectedFile={file}
              onSelectFile={(path) => {
                setFile(path);
                props.onOpenFile?.(path);
              }}
              onDownloadTranscript={props.onDownloadTranscript}
              onReload={props.onReload}
              moreTurns={props.moreTurns}
              onCopy={props.onCopy}
            />
          ) : (
            <div className="flex max-w-130 flex-col gap-4">
              <p className="m-0 text-body text-text">
                <b className="font-medium text-ink">{p.queue.lead}</b> {p.queue.text}
              </p>
              <StageList progress={p.queue.stages} heading="h2" />
            </div>
          )}
        </div>
        <StopDialog
          open={dialog === 'stop'}
          onOpenChange={(open) => {
            setDialog(open ? 'stop' : undefined);
          }}
          note={p.stopNote}
          onStop={props.onStop}
        />
        <RerunDialog
          open={dialog === 'rerun'}
          onOpenChange={(open) => {
            setDialog(open ? 'rerun' : undefined);
          }}
          ticket={p.ticket}
          onRerun={props.onRerun}
        />
      </>
    );
  };

  return (
    <ScreenFrame
      current="runs"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={nav}
      detail={panel}
    >
      {body()}
    </ScreenFrame>
  );
};
