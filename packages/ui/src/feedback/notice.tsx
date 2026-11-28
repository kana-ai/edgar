import type { ReactNode } from 'react';
import {
  Alert02Icon,
  InformationCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Icon,
  type IconSvgElement,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';

export type NoticeTone = 'neutral' | 'ok' | 'wait' | 'bad';

const LOOKS = {
  neutral: { icon: InformationCircleIcon, ink: 'text-muted' },
  ok: { icon: CheckmarkCircle02Icon, ink: 'text-ok' },
  wait: { icon: Clock01Icon, ink: 'text-wait' },
  bad: { icon: Alert02Icon, ink: 'text-bad' },
} as const satisfies Record<NoticeTone, { icon: IconSvgElement; ink: string }>;

export type NoticeProps = {
  tone?: NoticeTone | undefined;
  children: ReactNode;
  className?: string | undefined;
};

/** Inline notice or error: a status-coloured icon and line, never a box or a fill. */
export const Notice = ({ tone = 'neutral', children, className }: NoticeProps) => {
  const look = LOOKS[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      data-tone={tone}
      className={cn('flex min-w-0 items-start gap-2 text-body', look.ink, className)}
    >
      <span className="inline-flex h-5 items-center">
        <Icon icon={look.icon} size={16} />
      </span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
};
