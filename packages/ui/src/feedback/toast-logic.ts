export type ToastKind = 'plain' | 'working' | 'done' | 'failed';

export type ToastAction = { readonly label: string; readonly onAction: () => void };

export type ToastInput = {
  /** Showing the same id again updates that toast in place. */
  readonly id?: string | undefined;
  readonly kind?: ToastKind | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ToastAction | undefined;
};

export type Toast = {
  readonly id: string;
  readonly kind: ToastKind;
  readonly title: string;
  readonly description: string | undefined;
  readonly action: ToastAction | undefined;
  /** Clock time when this toast was last shown; its lifetime counts from here. */
  readonly shownAt: number;
  readonly leaving: boolean;
};

export const EXIT_MS = 200;

/** How long a toast stays, in running clock time; null while work is still going. */
export const lifetimeOf = (toast: Toast): number | null => {
  if (toast.kind === 'working') return null;
  if (toast.action !== undefined) return 6000;
  if (toast.description !== undefined) return 4000;
  return 2400;
};

/** Newest first. A known id keeps its place, takes the new content and restarts its lifetime. */
export const upsert = (
  toasts: readonly Toast[],
  input: ToastInput & { readonly id: string },
  now: number,
): readonly Toast[] => {
  const next: Toast = {
    id: input.id,
    kind: input.kind ?? 'plain',
    title: input.title,
    description: input.description,
    action: input.action,
    shownAt: now,
    leaving: false,
  };
  return toasts.some((toast) => toast.id === input.id)
    ? toasts.map((toast) => (toast.id === input.id ? next : toast))
    : [next, ...toasts];
};

export const markLeaving = (toasts: readonly Toast[], id: string): readonly Toast[] =>
  toasts.map((toast) => (toast.id === id ? { ...toast, leaving: true } : toast));

/** Removes a toast only if it is still leaving, so one shown again during its exit stays. */
export const removeLeft = (toasts: readonly Toast[], id: string): readonly Toast[] =>
  toasts.filter((toast) => toast.id !== id || !toast.leaving);

const remainingOf = (toast: Toast, now: number): number | null => {
  const lifetime = lifetimeOf(toast);
  return toast.leaving || lifetime === null ? null : toast.shownAt + lifetime - now;
};

export const expiredIds = (toasts: readonly Toast[], now: number): readonly string[] =>
  toasts.filter((toast) => (remainingOf(toast, now) ?? 1) <= 0).map((toast) => toast.id);

/** Milliseconds until the next toast expires, or null when none will. */
export const nextExpiry = (toasts: readonly Toast[], now: number): number | null =>
  toasts.reduce<number | null>((soonest, toast) => {
    const remaining = remainingOf(toast, now);
    if (remaining === null) return soonest;
    const wait = Math.max(0, remaining);
    return soonest === null ? wait : Math.min(soonest, wait);
  }, null);

/** A clock that stops while paused: `banked` is the time run before `since`. */
export type Clock = { readonly banked: number; readonly since: number | null };

export const startClock = (wall: number): Clock => ({ banked: 0, since: wall });

export const readClock = (clock: Clock, wall: number): number =>
  clock.banked + (clock.since === null ? 0 : wall - clock.since);

export const pauseClock = (clock: Clock, wall: number): Clock =>
  clock.since === null ? clock : { banked: readClock(clock, wall), since: null };

export const resumeClock = (clock: Clock, wall: number): Clock =>
  clock.since === null ? { banked: clock.banked, since: wall } : clock;
