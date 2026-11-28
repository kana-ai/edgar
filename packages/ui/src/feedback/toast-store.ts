import {
  type Clock,
  EXIT_MS,
  expiredIds,
  markLeaving,
  nextExpiry,
  pauseClock,
  readClock,
  removeLeft,
  resumeClock,
  startClock,
  type Toast,
  type ToastInput,
  upsert,
} from './toast-logic';

export type PromiseLabels<T> = {
  working: string;
  done: string | ((value: T) => string);
  failed: string | ((error: unknown) => string);
};

export type ToastStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly Toast[];
  show: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  /** Shows a working toast, then turns the same toast into done or failed. */
  promise: <T>(work: Promise<T>, labels: PromiseLabels<T>) => Promise<T>;
  pause: () => void;
  resume: () => void;
  /** Milliseconds until the next toast expires, or null when none will. */
  nextExpiry: () => number | null;
  dismissExpired: () => void;
};

export const createToastStore = (wall: () => number = () => performance.now()): ToastStore => {
  let toasts: readonly Toast[] = [];
  let clock: Clock = startClock(wall());
  let made = 0;
  const listeners = new Set<() => void>();
  const exits = new Map<string, ReturnType<typeof setTimeout>>();

  const set = (next: readonly Toast[]) => {
    toasts = next;
    for (const listener of listeners) listener();
  };
  const now = () => readClock(clock, wall());

  const show = (input: ToastInput): string => {
    made += 1;
    const id = input.id ?? `toast-${String(made)}`;
    /* A toast shown again during its exit must not be removed by the old exit timer. */
    clearTimeout(exits.get(id));
    exits.delete(id);
    set(upsert(toasts, { ...input, id }, now()));
    return id;
  };

  const dismiss = (id: string) => {
    set(markLeaving(toasts, id));
    clearTimeout(exits.get(id));
    exits.set(
      id,
      setTimeout(() => {
        exits.delete(id);
        set(removeLeft(toasts, id));
      }, EXIT_MS),
    );
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => toasts,
    show,
    dismiss,
    promise: <T>(work: Promise<T>, labels: PromiseLabels<T>): Promise<T> => {
      const id = show({ kind: 'working', title: labels.working });
      return work.then(
        (value) => {
          show({
            id,
            kind: 'done',
            title: typeof labels.done === 'string' ? labels.done : labels.done(value),
          });
          return value;
        },
        (error: unknown) => {
          const title = typeof labels.failed === 'string' ? labels.failed : labels.failed(error);
          show({ id, kind: 'failed', title });
          return work;
        },
      );
    },
    pause: () => {
      clock = pauseClock(clock, wall());
    },
    resume: () => {
      clock = resumeClock(clock, wall());
    },
    nextExpiry: () => nextExpiry(toasts, now()),
    dismissExpired: () => {
      for (const id of expiredIds(toasts, now())) dismiss(id);
    },
  };
};

/** The app's toasts, shown by the one `<Toaster />`. */
export const toastStore = createToastStore();

export const toast = Object.assign((input: ToastInput) => toastStore.show(input), {
  dismiss: toastStore.dismiss,
  promise: toastStore.promise,
});
