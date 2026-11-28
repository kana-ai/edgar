import type { CSSProperties, ReactNode } from 'react';
import { Alert02Icon, Icon, type IconSvgElement } from '#ui/icon/index';
import { cn } from '#ui/styling/index';

export type FrameStatus = 'warning' | 'error';

export type FrameNotice = {
  readonly status: FrameStatus;
  /** One line; bold the first sentence, e.g. <b>Connection lost.</b> Retrying in 4 s. */
  readonly message: ReactNode;
  readonly icon?: IconSvgElement | undefined;
  readonly action?: { readonly label: string; readonly onClick: () => void } | undefined;
};

/** Fixed hex, not theme tokens: white text has to keep its contrast in light and dark alike. */
const FILL = {
  warning: 'bg-frame-warning',
  error: 'bg-frame-error',
} as const satisfies Record<FrameStatus, string>;

const HATCH: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(-62deg, rgb(255 255 255 / 0.07) 0 14px, transparent 14px 36px)',
};

export type NotificationFrameProps = {
  /** Leave it out when all is well; the children stay mounted either way. */
  notice?: FrameNotice | undefined;
  children: ReactNode;
  className?: string | undefined;
};

/** Wraps the whole app, sidebar included, in a solid status colour with a bar on top. */
export const NotificationFrame = ({ notice, children, className }: NotificationFrameProps) => (
  <div
    data-status={notice?.status}
    className={cn(
      'flex h-dvh min-h-0 flex-col',
      'transition-[background-color,padding] duration-160 ease-arrive motion-reduce:transition-none',
      notice === undefined ? 'bg-canvas' : ['rounded-tray px-[5px] pb-[5px]', FILL[notice.status]],
      className,
    )}
  >
    {notice === undefined ? null : (
      <div
        role={notice.status === 'error' ? 'alert' : 'status'}
        style={HATCH}
        className="flex min-h-[42px] shrink-0 items-center gap-2.5 py-1.5 ps-[9px] pe-1 text-toast leading-[1.35] font-medium text-white"
      >
        <Icon icon={notice.icon ?? Alert02Icon} size={20} className="size-4.5" />
        <p className="m-0 min-w-0 flex-1 truncate [&_b]:font-semibold">{notice.message}</p>
        {notice.action === undefined ? null : (
          <button
            type="button"
            onClick={notice.action.onClick}
            className={cn(
              'h-7 shrink-0 cursor-pointer rounded-[8px] border-0 bg-black/20 px-2.5 text-body font-medium text-white',
              'transition-colors duration-140 ease-arrive motion-reduce:transition-none hover-fine:hover:bg-black/28',
              'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white',
            )}
          >
            {notice.action.label}
          </button>
        )}
      </div>
    )}
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas',
        notice !== undefined && 'rounded-card shadow-[0_1px_2px_rgb(0_0_0/0.06)]',
      )}
    >
      {children}
    </div>
  </div>
);
