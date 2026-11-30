import { type ShownState, StatusChip, StatusIcon } from '#ui/data-display/index';
import {
  Alert02Icon,
  Bug01Icon,
  ChatGptIcon,
  ClaudeIcon,
  Clock01Icon,
  GitMergeIcon,
  GithubIcon,
  HeadsetIcon,
  Icon,
  type IconSvgElement,
  Mail01Icon,
  PlayCircleIcon,
  SlackIcon,
  Task01Icon,
  ViewOffIcon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { ExtensionLogo, Health, Triage, TriageKind } from './types';

const LOGOS = {
  linear: Task01Icon,
  github: GithubIcon,
  claude: ClaudeIcon,
  openai: ChatGptIcon,
  slack: SlackIcon,
  mail: Mail01Icon,
  bug: Bug01Icon,
  inbox: HeadsetIcon,
} as const satisfies Record<ExtensionLogo, IconSvgElement>;

/** The extension's mark in a quiet rounded square: 28px in the list, 22px in a panel header. */
export const LogoTile = ({ logo, small = false }: { logo: ExtensionLogo; small?: boolean }) => (
  <span
    aria-hidden="true"
    className={cn(
      'inline-flex shrink-0 items-center justify-center bg-panel text-ink inset-ring-[0.5px] inset-ring-rule',
      small ? 'size-5.5 rounded-[6px]' : 'size-7 rounded-[8px]',
    )}
  >
    <Icon icon={LOGOS[logo]} size={16} className={small ? 'size-3.25' : undefined} />
  </span>
);

const PROBLEM_ICON = { alert: Alert02Icon, clock: Clock01Icon } as const satisfies Record<
  'alert' | 'clock',
  IconSvgElement
>;

const CALM = {
  healthy: { state: 'succeeded', label: 'Healthy' },
  checking: { state: 'running', label: 'Checking' },
  paused: { state: 'parked', label: 'Paused' },
} as const satisfies Record<
  Exclude<Health, { kind: 'problem' }>['kind'],
  { state: ShownState; label: string }
>;

/** A status as a chip, as the panel header and crumb show it. */
export const HealthChip = ({ health }: { health: Health }) =>
  health.kind === 'problem' ? (
    <StatusChip
      state={health.tone === 'bad' ? 'failed' : 'waiting'}
      label={health.label}
      icon={PROBLEM_ICON[health.icon]}
    />
  ) : (
    <StatusChip state={CALM[health.kind].state} label={CALM[health.kind].label} />
  );

/** A status in a list row: a mark and a word while all is well, a chip once it needs a look. */
export const HealthMark = ({ health }: { health: Health }) =>
  health.kind === 'problem' ? (
    <span className="inline-flex rounded-chip bg-panel">
      <HealthChip health={health} />
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-1.5 text-meta whitespace-nowrap text-text">
      <span aria-hidden="true" className="inline-flex">
        <StatusIcon state={CALM[health.kind].state} />
      </span>
      {CALM[health.kind].label}
    </span>
  );

const TRIAGE = {
  run: { state: 'running', icon: PlayCircleIcon },
  merged: { state: 'cancelled', icon: GitMergeIcon },
  ignored: { state: 'cancelled', icon: ViewOffIcon },
  asked: { state: 'waiting', icon: undefined },
  held: { state: 'parked', icon: undefined },
} as const satisfies Record<TriageKind, { state: ShownState; icon: IconSvgElement | undefined }>;

/** What triage decided for an item, as a small chip; the panel colour under a chip keeps its contrast on a selected row. */
export const TriageChip = ({ triage }: { triage: Triage }) => {
  const look = TRIAGE[triage.kind];
  return (
    <span className="inline-flex rounded-chip bg-panel">
      <StatusChip size="sm" state={look.state} label={triage.label} icon={look.icon} />
    </span>
  );
};
