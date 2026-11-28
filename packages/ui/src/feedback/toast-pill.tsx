import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { Alert02Icon, Icon, Tick02Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { type Size, type Slot, swipeDismisses } from './toast-geometry';
import type { Toast, ToastKind } from './toast-logic';

const Glyph = ({ kind }: { kind: ToastKind }) => {
  switch (kind) {
    case 'plain':
      return null;
    case 'working':
      return (
        <span className="size-4 rounded-full border-2 border-line border-t-ink motion-safe:animate-spin" />
      );
    case 'done':
      return (
        <span className="inline-flex size-4 items-center justify-center rounded-full bg-ok text-panel">
          <Icon icon={Tick02Icon} size={14} className="size-[11px] [&_path]:[stroke-width:2.6]" />
        </span>
      );
    case 'failed':
      return <Icon icon={Alert02Icon} size={20} className="text-bad" />;
    default:
      kind satisfies never;
      throw new Error('unreachable');
  }
};

type Drag = { readonly startY: number; readonly startedAt: number };

type ToastPillProps = {
  toast: Toast;
  slot: Slot;
  depth: number;
  onDismiss: (id: string) => void;
  onSize: (id: string, size: Size | null) => void;
};

export const ToastPill = ({ toast, slot, depth, onDismiss, onSize }: ToastPillProps) => {
  const content = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const { id, kind, title, description, action } = toast;

  useEffect(() => {
    const element = content.current;
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      onSize(id, { width: element.offsetWidth, height: element.offsetHeight });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      onSize(id, null);
    };
  }, [id, onSize]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('button') !== null) return;
    drag.current = { startY: event.clientY, startedAt: event.timeStamp };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null) return;
    const dy = event.clientY - drag.current.startY;
    /* Pulling away from the top edge only stretches a little. */
    setOffset(dy < 0 ? dy : dy * 0.2);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    const started = drag.current;
    drag.current = null;
    if (started === null) return;
    const distance = started.startY - event.clientY;
    const speed = distance / Math.max(1, event.timeStamp - started.startedAt);
    /* Dropping the offset lets the exit animate from where the finger let go. */
    setOffset(null);
    if (swipeDismisses(distance, speed)) onDismiss(id);
  };
  const cancel = () => {
    drag.current = null;
    setOffset(null);
  };

  const hidden = slot.opacity === 0;
  return (
    <li
      aria-hidden={hidden || undefined}
      className={cn(
        'absolute top-0 left-1/2 w-max origin-top transition-[translate,scale,opacity] duration-300 ease-resize motion-reduce:transition-none',
        (hidden || toast.leaving) && 'pointer-events-none',
      )}
      style={{
        translate: `-50% ${String(slot.y)}px`,
        scale: String(slot.scale),
        opacity: slot.opacity,
        zIndex: depth,
      }}
    >
      <div
        role={kind === 'failed' ? 'alert' : undefined}
        data-leaving={toast.leaving || undefined}
        data-dragging={offset !== null || undefined}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        className={cn(
          'touch-none overflow-hidden rounded-[18px] bg-glass text-ink shadow-toast backdrop-blur-[12px] select-none',
          '[@media(prefers-reduced-transparency:reduce)]:bg-panel [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none',
          'transition-[width,height,translate,scale,opacity] duration-300 ease-resize motion-reduce:transition-none',
          'starting:-translate-y-2 starting:scale-98 starting:opacity-0',
          'data-[leaving]:-translate-y-2 data-[leaving]:scale-98 data-[leaving]:opacity-0 data-[leaving]:duration-200',
          'data-[dragging]:transition-none',
        )}
        style={{
          ...(slot.size === undefined ? {} : { width: slot.size.width, height: slot.size.height }),
          ...(offset === null ? {} : { translate: `0 ${String(offset)}px` }),
        }}
      >
        <div
          ref={content}
          className={cn(
            'grid max-w-[calc(100vw-32px)] grid-cols-[auto_minmax(0,1fr)_auto] items-center text-toast transition-opacity duration-200 motion-reduce:transition-none',
            description === undefined ? 'w-max whitespace-nowrap' : 'w-[340px] pt-0.5',
            kind === 'plain' ? 'ps-4' : 'ps-3',
            action === undefined ? 'pe-4' : 'pe-1',
            !slot.showContent && 'opacity-0',
          )}
        >
          {kind === 'plain' ? (
            <span />
          ) : (
            <span
              key={kind}
              className="me-3 inline-flex size-4 items-center justify-center transition-[scale,opacity,filter] duration-300 ease-pop motion-reduce:transition-none starting:scale-25 starting:opacity-0 starting:blur-[4px]"
            >
              <Glyph kind={kind} />
            </span>
          )}
          <span
            key={title}
            className={cn(
              'block h-9 min-w-0 truncate leading-9 transition-[opacity,filter] duration-240 motion-reduce:transition-none starting:opacity-0 starting:blur-[4px]',
              description !== undefined && 'font-semibold',
            )}
          >
            {title}
          </span>
          {action === undefined ? (
            <span />
          ) : (
            <Button
              variant="primary"
              className="ms-7 rounded-pill px-3"
              onClick={() => {
                action.onAction();
                onDismiss(id);
              }}
            >
              {action.label}
            </Button>
          )}
          {description === undefined ? null : (
            <p className="col-span-2 col-start-2 -mt-1.5 mb-0 pe-2 pb-2.5 text-body leading-[18px] text-text">
              {description}
            </p>
          )}
        </div>
      </div>
    </li>
  );
};
