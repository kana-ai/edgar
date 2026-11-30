import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';
import { ArrowDown02Icon, Icon } from '#ui/icon/index';

/** A pill over the composer, e.g. Stop or Jump to latest. */
export const Pill = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex h-[30px] cursor-pointer items-center gap-2 rounded-pill border-0 bg-panel ps-3 pe-1.5 text-body leading-none font-medium text-ink shadow-pop outline-none focus-visible:ring-2 focus-visible:ring-focus"
  >
    {children}
  </button>
);

/** A scrolled-up reader is told what arrived below, until the app clears the count. */
export const useMessageLog = (newBelow: number, onJumpToLatest: (() => void) | undefined) => {
  const log = useRef<HTMLDivElement>(null);
  const jump =
    newBelow > 0 ? (
      <Pill
        onClick={() => {
          /* The log's scroll listener pins it again once it reaches the bottom. */
          const el = log.current;
          el?.scrollTo({ top: el.scrollHeight });
          onJumpToLatest?.();
        }}
      >
        <Icon icon={ArrowDown02Icon} size={14} />
        Jump to latest
        <span className="font-normal text-muted">{`${newBelow} new`}</span>
      </Pill>
    ) : null;
  return { log, jump };
};

/** The scrolling column of messages, 680 wide, faded where it meets the header; the newest sits at the bottom. */
export const MessageLog = ({
  log,
  top,
  children,
}: {
  log: RefObject<HTMLDivElement | null>;
  /** Scrolled to the top, the fade moves to the bottom edge. */
  top: boolean;
  children: ReactNode;
}) => {
  const content = useRef<HTMLDivElement>(null);
  /* True while the reader is at the newest message, so growth keeps them there. */
  const pinned = useRef(!top);
  useLayoutEffect(() => {
    const el = log.current;
    const inner = content.current;
    if (el === null || inner === null) return undefined;
    const stick = () => {
      if (pinned.current) el.scrollTo({ top: el.scrollHeight });
    };
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    };
    stick();
    el.addEventListener('scroll', onScroll);
    /*
     * Sizes catch images and fonts; mutations catch a fold and unfold inside one frame,
     * which a size check alone sees as no change.
     */
    const sized = new ResizeObserver(stick);
    const changed = new MutationObserver(stick);
    sized.observe(inner);
    changed.observe(inner, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      sized.disconnect();
      changed.disconnect();
    };
  }, [log]);
  return (
    <div
      ref={log}
      /* No tabIndex: browsers make a scroller with nothing focusable inside reachable by keyboard. */
      className={
        top
          ? 'min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset [mask-image:linear-gradient(to_top,transparent_0,var(--color-ink)_48px)]'
          : 'min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset [mask-image:linear-gradient(to_bottom,transparent_0,var(--color-ink)_40px)]'
      }
    >
      <div
        ref={content}
        role="log"
        aria-label="Messages"
        className="flex min-h-full flex-col items-center justify-end px-6 pt-6 pb-4"
      >
        <div className="flex w-full max-w-[680px] flex-col gap-[22px]">{children}</div>
      </div>
    </div>
  );
};
