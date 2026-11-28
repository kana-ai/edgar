import {
  type FocusEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { pileBox, type Size, slotAt } from './toast-geometry';
import { ToastPill } from './toast-pill';
import { type ToastStore, toastStore } from './toast-store';

const watchVisibility = (onChange: () => void) => {
  document.addEventListener('visibilitychange', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
  };
};
const isHidden = () => document.hidden;
const isHiddenOnServer = () => false;

export type ToasterProps = {
  /** The shared app store by default; pass another to isolate toasts, as in tests. */
  store?: ToastStore | undefined;
};

/** The one toast pile, top centre. F8 focuses it, Esc dismisses the front toast. */
export const Toaster = ({ store = toastStore }: ToasterProps) => {
  const toasts = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const hidden = useSyncExternalStore(watchVisibility, isHidden, isHiddenOnServer);
  const region = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<Element | null>(null);
  const [pointing, setPointing] = useState(false);
  const [focused, setFocused] = useState(false);
  const [sizes, setSizes] = useState<ReadonlyMap<string, Size>>(new Map());

  /* An emptied pile shrinks under the pointer without a pointerleave. */
  if (toasts.length === 0 && pointing) setPointing(false);
  const open = toasts.length > 0 && (pointing || focused);
  const paused = open || hidden;

  useEffect(() => {
    if (paused) store.pause();
    else store.resume();
  }, [store, paused]);

  useEffect(() => {
    if (paused) return undefined;
    const wait = store.nextExpiry();
    if (wait === null) return undefined;
    /* Timers round down to whole milliseconds; firing early would expire nothing and never re-arm. */
    const timer = setTimeout(store.dismissExpired, Math.ceil(wait));
    return () => {
      clearTimeout(timer);
    };
  }, [store, toasts, paused]);

  const emptied = toasts.every((toast) => toast.leaving);
  useEffect(() => {
    if (!focused || !emptied) return;
    const back = returnFocus.current;
    returnFocus.current = null;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    /* Either way the pile blurs, and onBlur clears `focused`. */
    else region.current?.blur();
  }, [focused, emptied]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const pile = region.current;
      if (pile === null) return;
      if (event.key === 'F8') {
        if (store.getSnapshot().every((toast) => toast.leaving)) return;
        event.preventDefault();
        if (!pile.contains(document.activeElement)) returnFocus.current = document.activeElement;
        pile.focus();
        return;
      }
      if (event.key !== 'Escape' || !pile.contains(document.activeElement)) return;
      const front = store.getSnapshot().find((toast) => !toast.leaving);
      if (front === undefined) return;
      event.stopPropagation();
      store.dismiss(front.id);
      pile.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [store]);

  const onSize = useCallback((id: string, size: Size | null) => {
    setSizes((current) => {
      const next = new Map(current);
      if (size === null) next.delete(id);
      else next.set(id, size);
      return next;
    });
  }, []);

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node && event.currentTarget.contains(next))) setFocused(false);
  };

  const measured = toasts.map((toast) => sizes.get(toast.id));
  const box = pileBox(measured, open);
  return (
    <section aria-label="Notifications (F8)" className="fixed top-4 left-1/2 z-50 -translate-x-1/2">
      <div
        ref={region}
        tabIndex={-1}
        data-open={open || undefined}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={onBlur}
        onPointerEnter={() => {
          setPointing(true);
        }}
        onPointerLeave={() => {
          setPointing(false);
        }}
        className="outline-none transition-[height] duration-300 ease-resize motion-reduce:transition-none"
        style={{ width: box.width, height: box.height }}
      >
        <ol aria-live="polite" className="relative m-0 h-full list-none p-0">
          {toasts.map((toast, index) => (
            <ToastPill
              key={toast.id}
              toast={toast}
              slot={slotAt(measured, index, open)}
              depth={toasts.length - index}
              onDismiss={store.dismiss}
              onSize={onSize}
            />
          ))}
        </ol>
      </div>
    </section>
  );
};
