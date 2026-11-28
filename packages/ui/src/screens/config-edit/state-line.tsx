import type { ReactNode } from 'react';
import {
  Alert02Icon,
  Icon,
  InformationCircleIcon,
  type IconSvgElement,
  SquareLock01Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';

export type StateLineTone = 'info' | 'locked' | 'wait' | 'bad';

const LOOK = {
  info: { icon: InformationCircleIcon, ink: 'text-muted' },
  locked: { icon: SquareLock01Icon, ink: 'text-muted' },
  wait: { icon: Alert02Icon, ink: 'text-wait' },
  bad: { icon: Alert02Icon, ink: 'text-bad' },
} as const satisfies Record<StateLineTone, { icon: IconSvgElement; ink: string }>;

export type StateLineProps = {
  tone: StateLineTone;
  /** The bold start, e.g. "The daily limit was reached at 15:42." */
  lead?: string | undefined;
  children: ReactNode;
  /** One button at the end of the line. */
  action?: ReactNode | undefined;
  className?: string | undefined;
};

/** A plain line about the page's state: a coloured icon, ink text, no box. */
export const StateLine = ({ tone, lead, children, action, className }: StateLineProps) => (
  <div
    role={tone === 'bad' ? 'alert' : 'status'}
    className={cn('flex items-start gap-2 text-body text-text', className)}
  >
    <Icon icon={LOOK[tone].icon} size={16} className={cn('mt-0.5 shrink-0', LOOK[tone].ink)} />
    <p className="m-0 min-w-0 flex-1">
      {lead === undefined ? null : <b className="font-medium text-ink">{`${lead} `}</b>}
      {children}
    </p>
    {action === undefined ? null : <div className="-mt-1 shrink-0">{action}</div>}
  </div>
);
