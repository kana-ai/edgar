import {
  Alert02Icon,
  BubbleChatQuestionIcon,
  CheckmarkCircle02Icon,
  Icon,
  type IconSvgElement,
  PauseCircleIcon,
  Queue01Icon,
  StopCircleIcon,
  Tick02Icon,
  UnavailableIcon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';

/** The engine's run and step states, the same as the API's. */
export type RunState =
  | 'pending'
  | 'claimed'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'parked';

/** A state the console shows: an engine state, or `declined`, a run that ended because Edgar declined its card. */
export type ShownState = RunState | 'declined';

type Tone = 'wait' | 'run' | 'ok' | 'bad' | 'muted';

/** `chip` replaces the list mark inside a chip, as the canvas draws chips with icons. */
type Look = {
  label: string;
  tone: Tone;
  mark: 'dot' | 'ring' | IconSvgElement;
  chip?: IconSvgElement;
};

const LOOKS = {
  pending: { label: 'Queued', tone: 'muted', mark: Queue01Icon },
  claimed: { label: 'Starting', tone: 'run', mark: 'ring' },
  running: { label: 'Running', tone: 'run', mark: 'ring' },
  waiting: { label: 'Waiting on you', tone: 'wait', mark: 'dot', chip: BubbleChatQuestionIcon },
  succeeded: { label: 'Done', tone: 'ok', mark: CheckmarkCircle02Icon, chip: Tick02Icon },
  failed: { label: 'Failed', tone: 'bad', mark: Alert02Icon },
  cancelled: { label: 'Stopped', tone: 'muted', mark: StopCircleIcon },
  parked: { label: 'Parked', tone: 'muted', mark: PauseCircleIcon },
  declined: { label: 'Declined', tone: 'wait', mark: UnavailableIcon },
} as const satisfies Record<ShownState, Look>;

const INK: Record<Tone, string> = {
  wait: 'text-wait',
  run: 'text-run',
  ok: 'text-ok',
  bad: 'text-bad',
  muted: 'text-muted',
};

const SOFT: Record<Tone, string> = {
  wait: 'bg-wait-soft text-wait',
  run: 'bg-run-soft text-run',
  ok: 'bg-ok-soft text-ok',
  bad: 'bg-bad-soft text-bad',
  muted: 'bg-wash text-text',
};

const Mark = ({ mark, small = false }: { mark: Look['mark']; small?: boolean }) => {
  if (mark === 'dot') return <span className="size-1.5 rounded-full bg-current" />;
  if (mark === 'ring') {
    return (
      <span className="size-3 rounded-full border-[1.5px] border-current border-e-transparent motion-safe:animate-spin" />
    );
  }
  return <Icon icon={mark} size={14} className={small ? 'size-3' : undefined} />;
};

export type StatusIconProps = { state: ShownState; className?: string | undefined };

/** The 16px mark used in lists and timelines; the label is for screen readers. */
export const StatusIcon = ({ state, className }: StatusIconProps) => {
  const look: Look = LOOKS[state];
  return (
    <span
      className={cn('inline-flex size-4 items-center justify-center', INK[look.tone], className)}
    >
      <span className="inline-flex" aria-hidden="true">
        <Mark mark={look.mark} />
      </span>
      <span className="sr-only">{look.label}</span>
    </span>
  );
};

export type StatusChipProps = {
  state: ShownState;
  /** Overrides the label, e.g. "Merged" for a succeeded run with a pull request. */
  label?: string | undefined;
  /** Overrides the mark, e.g. a pull request for a run waiting on an approval. */
  icon?: IconSvgElement | undefined;
  /** Small fits a table cell: 11px text and a 12px mark, as in the runs table. */
  size?: ChipSize | undefined;
  className?: string | undefined;
};

export type ChipSize = 'md' | 'sm';

const CHIP_SIZES = {
  md: 'h-5 gap-1 px-1.5 text-meta',
  sm: 'h-[18px] gap-[3px] px-[5px] text-[11px] leading-none',
} as const satisfies Record<ChipSize, string>;

export const StatusChip = ({ state, label, icon, size = 'md', className }: StatusChipProps) => {
  const look: Look = LOOKS[state];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-chip font-medium whitespace-nowrap',
        CHIP_SIZES[size],
        SOFT[look.tone],
        className,
      )}
    >
      <span
        className={cn(
          'inline-flex items-center justify-center',
          size === 'sm' ? 'size-3' : 'size-3.5',
        )}
        aria-hidden="true"
      >
        <Mark mark={icon ?? look.chip ?? look.mark} small={size === 'sm'} />
      </span>
      {label ?? look.label}
    </span>
  );
};
