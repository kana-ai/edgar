import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import {
  formatCents,
  KindTile,
  PropertyList,
  StatusChip,
  StatusIcon,
  Ticket,
} from '#ui/data-display/index';
import { AiBrain01Icon, ArrowLeft01Icon, ArrowRight01Icon, Icon } from '#ui/icon/index';
import { usePaged } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, Skeleton } from '#ui/screens/frame/index';
import { DetailPanel } from '#ui/surfaces/index';
import type { CostLine, DayCost, Overrun } from '#ui/screens/usage/types';

const RULE =
  'before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:border-t before:border-dashed before:border-rule';

/**
 * Runs with their cost, a page at a time: held by the limit, or every run on one day.
 * @param props The lines.
 * @returns The list and its pager.
 */
const CostLines = ({ lines }: { lines: readonly CostLine[] }) => {
  const [shown, pager] = usePaged(
    lines,
    lines.length === 1 ? 'run' : 'runs',
    'ps-0 pe-0',
    'Pages of the panel’s runs',
  );
  return (
    <>
      <ul className="m-0 list-none p-0">
        {shown.map((line, i) => (
          <li
            key={line.ticket}
            className={cn('relative flex flex-col gap-0.5 py-2.25', i > 0 && RULE)}
          >
            <span className="flex min-w-0 items-center gap-2 text-body text-ink">
              <StatusIcon state={line.state} />
              <Ticket id={line.ticket} className="min-w-0" />
              <span className="min-w-0 flex-1 truncate">{line.title}</span>
              <span className="shrink-0 text-meta text-muted">
                {line.cents === 0 ? '$0' : formatCents(line.cents)}
              </span>
            </span>
            <span className="ps-6 text-meta text-muted">{line.detail}</span>
          </li>
        ))}
      </ul>
      {lines.length === 0 ? null : pager}
    </>
  );
};

export const HeldPanel = ({
  lines,
  onClose,
}: {
  lines: readonly CostLine[];
  onClose: () => void;
}) => (
  <DetailPanel
    open
    onClose={onClose}
    label="Held by the daily limit"
    tile={null}
    title={
      <>
        Held by today’s limit <span className="font-normal text-muted">{lines.length}</span>
      </>
    }
    className="w-92"
  >
    <div className="flex flex-col gap-3">
      <CostLines lines={lines} />
      <p className="m-0 text-body text-text">
        Each keeps its place and its work so far. Nothing re-runs a finished stage.
      </p>
      <p className="m-0 text-body text-muted">
        Operators can still answer and approve; only new model calls wait.
      </p>
    </div>
  </DetailPanel>
);

export type OverrunPanelProps = {
  overrun: Overrun;
  canManage: boolean;
  onClose: () => void;
  /** Stops the run; the panel shows no Stop without it. */
  onStop?: ((ticket: string) => void) | undefined;
  /** Raises the run's limit; the panel shows no raise without it. */
  onAdd?: ((ticket: string) => void) | undefined;
};

/** A run parked at its own limit: the same panel and choices as the Run page, each choice only when it has a handler. */
export const OverrunPanel = ({ overrun, canManage, onClose, onStop, onAdd }: OverrunPanelProps) => (
  <DetailPanel
    open
    onClose={onClose}
    label={`${overrun.ticket} at its limit`}
    tile={
      <KindTile tone="wait">
        <Icon icon={AiBrain01Icon} size={14} />
      </KindTile>
    }
    title={`${overrun.ticket} at its limit`}
    sub={overrun.sub}
    status={<StatusChip state="parked" />}
  >
    <PropertyList
      items={overrun.properties.map((p) => ({
        label: p.label,
        value: p.bad === true ? <span className="text-bad">{p.value}</span> : p.value,
      }))}
    />
    <div className="flex flex-col gap-5">
      {overrun.notes.map((note) =>
        note.startsWith('What to do:') ? (
          <p key={note} className="m-0 text-body text-text">
            <b className="font-medium text-ink">What to do:</b>
            {note.slice('What to do:'.length)}
          </p>
        ) : (
          <p key={note} className="m-0 text-body text-text">
            {note}
          </p>
        ),
      )}
      {canManage && (onStop !== undefined || onAdd !== undefined) ? (
        <div className="flex gap-2">
          {onStop === undefined ? null : (
            <Button
              onClick={() => {
                onStop(overrun.ticket);
              }}
            >
              Stop run
            </Button>
          )}
          {onAdd === undefined ? null : (
            <Button
              variant="primary"
              onClick={() => {
                onAdd(overrun.ticket);
              }}
            >
              {overrun.addLabel}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  </DetailPanel>
);

export type DayPanelProps = {
  day: DayCost;
  lines: Remote<readonly CostLine[], 'unavailable'>;
  previous?: string | undefined;
  next?: string | undefined;
  onDay: (key: string) => void;
  onClose: () => void;
};

/**
 * The day's runs and their total, grey bars while they load, or Retry when they did not.
 * @param props The day, its runs, and Retry, which opens the day again.
 * @returns The panel's body.
 */
const DayRuns = ({ day, lines, onDay }: Pick<DayPanelProps, 'day' | 'lines' | 'onDay'>) => {
  if (lines.state === 'loading') {
    return (
      <div
        aria-busy="true"
        aria-label="Loading the day’s runs"
        className="flex flex-col gap-3 py-2"
      >
        {[180, 220, 160].map((width) => (
          <Skeleton key={width} width={width} />
        ))}
      </div>
    );
  }
  if (!lines.result.ok) {
    return (
      <StatePage
        size="section"
        figure={<Figure name="plug" label="A plug pulled from its socket" />}
        title="Runs didn’t load"
        action={
          <Button
            onClick={() => {
              onDay(day.key);
            }}
          >
            Retry
          </Button>
        }
      >
        The server didn’t answer. The day’s total on the chart is still right.
      </StatePage>
    );
  }
  const runs = lines.result.value;
  return (
    <div className="flex flex-col gap-2">
      <CostLines key={day.key} lines={runs} />
      <p className="m-0 flex justify-between border-t border-line pt-2.5 text-meta text-muted">
        <span>{runs.length === 1 ? '1 run' : `${runs.length} runs`}</span>
        <b className="font-medium text-ink">{formatCents(day.cents)}</b>
      </p>
    </div>
  );
};

/** A bar opened: every run that day with its cost, summing to the bar. */
export const DayPanel = ({ day, lines, previous, next, onDay, onClose }: DayPanelProps) => (
  <DetailPanel
    open
    onClose={onClose}
    label={day.long}
    tile={null}
    title={day.long}
    className="w-92"
    status={
      <span className="flex">
        <Button
          variant="quiet"
          disabled={previous === undefined}
          iconOnly={{ label: 'Previous day' }}
          startIcon={<Icon icon={ArrowLeft01Icon} size={16} className="text-muted" />}
          onClick={() => {
            if (previous !== undefined) onDay(previous);
          }}
        />
        <Button
          variant="quiet"
          disabled={next === undefined}
          iconOnly={{ label: 'Next day' }}
          startIcon={<Icon icon={ArrowRight01Icon} size={16} className="text-muted" />}
          onClick={() => {
            if (next !== undefined) onDay(next);
          }}
        />
      </span>
    }
  >
    <DayRuns day={day} lines={lines} onDay={onDay} />
  </DetailPanel>
);
