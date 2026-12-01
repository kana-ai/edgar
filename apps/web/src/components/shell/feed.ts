import { Events, type OutputOf } from '@edgar/contracts';

/** The feed's news after a cursor: what changed, and where to read from next. */
export type News = OutputOf<'events'>;

/** One change the feed names: a run, the configuration or the members. */
export type Change = News['events'][number];

const runPage = /^\/runs\/([^/]+)(?:\/answer)?$/;

const feederPage = /^\/integrations\/feeders\/[^/]+$/;

/**
 * Finds the changes that leave the page at an address stale: its run on a run page, any run on Home, Runs, Errors and a feeder's page, the configuration on Settings and Integrations, and the members on Settings.
 * @param pathname The address's path.
 * @returns A test of one change, or undefined for a page no change leaves stale.
 */
export function watchOf(pathname: string): ((change: Change) => boolean) | undefined {
  const runId = runPage.exec(pathname)?.[1];
  if (runId !== undefined) return (change) => change.kind === 'run' && change.runId === runId;
  if (feederPage.test(pathname)) return (change) => change.kind === 'run';
  switch (pathname) {
    case '/':
    case '/runs':
    case '/errors':
      return (change) => change.kind === 'run';
    case '/settings':
      return (change) => change.kind !== 'run';
    case '/integrations':
      return (change) => change.kind === 'config';
    default:
      return undefined;
  }
}

/**
 * Says how long to wait after failed reads in a row: one second, doubling, thirty seconds at most.
 * @param failures The failed reads in a row, one or more.
 * @returns The wait in milliseconds.
 */
export function backoffOf(failures: number): number {
  return Math.min(1000 * 2 ** (failures - 1), 30_000);
}

/** The clock and the timer a limited action runs on; tests give fake ones. */
interface Timers {
  readonly now: () => number;
  readonly after: (milliseconds: number, run: () => void) => () => void;
}

/** An action that runs at most once per spacing and never over its last run still landing, and drops a run still waiting on cancel. */
interface Limited {
  readonly request: () => void;
  readonly cancel: () => void;
}

const browserTimers: Timers = {
  now: Date.now,
  after: (milliseconds, run) => {
    const timer = setTimeout(run, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};

/**
 * Wraps an action so it runs at most once per spacing: a request inside the spacing waits for its end, and requests made meanwhile join that one run. An action that returns a promise is landing until it settles; requests made meanwhile join one run after it, since a page refresh started over one still loading drops that one, and a page whose news comes faster than it loads would never show it.
 * @param run The action, and the promise of its landing, if it has one.
 * @param spacing The least time between two runs, in milliseconds.
 * @param timers The clock and the timer.
 * @returns The limited action.
 */
export function limited(
  run: () => PromiseLike<void> | undefined,
  spacing: number,
  timers: Timers = browserTimers,
): Limited {
  let last = Number.NEGATIVE_INFINITY;
  let waiting: (() => void) | undefined;
  let landing = false;
  let again = false;
  const landed = (): void => {
    landing = false;
    if (again) request();
  };
  const request = (): void => {
    again = landing;
    if (landing || waiting !== undefined) return;
    waiting = timers.after(Math.max(0, last + spacing - timers.now()), () => {
      waiting = undefined;
      last = timers.now();
      const running = run();
      landing = running !== undefined;
      running?.then(landed, landed);
    });
  };
  return {
    request,
    cancel: () => {
      waiting?.();
      waiting = undefined;
      again = false;
    },
  };
}

/**
 * Resolves after a time, or at once when the signal aborts.
 * @param milliseconds How long to wait.
 * @param signal Ends the wait early.
 * @returns Once the time passed or the signal aborted.
 */
export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** The fetch a read goes through; tests give a fake one. */
type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Reads the feed once through the web server's events route: the head at once, or after a cursor waiting up to 25 seconds for news. It is a plain fetch, not a server action, so a long wait never holds up a send or a page refresh.
 * @param after The cursor to read after, or none for the head.
 * @param signal Cancels the read.
 * @param request The fetch to read through.
 * @returns The news, or undefined when the read failed.
 */
export async function readNews(
  after: string | undefined,
  signal: AbortSignal,
  request: Fetch = fetch,
): Promise<News | undefined> {
  const query = new URLSearchParams({ wait: after === undefined ? '0' : '25' });
  if (after !== undefined) query.set('after', after);
  const response = await request(`/api/events?${query.toString()}`, {
    signal,
    cache: 'no-store',
  }).then(
    (answer) => (answer.ok ? answer : undefined),
    () => undefined,
  );
  const body = await response?.json().then(
    (value: unknown) => value,
    () => undefined,
  );
  const news = Events.safeParse(body);
  return news.success ? news.data : undefined;
}

/** The page whose visibility a wait follows; tests give a fake one. */
type Page = EventTarget & { readonly visibilityState: DocumentVisibilityState };

/**
 * Resolves once the tab is shown again, or at once when the signal aborts.
 * @param signal Ends the wait early.
 * @param page The page to watch.
 * @returns Once the tab is visible or the signal aborted.
 */
export function untilVisible(signal: AbortSignal, page: Page = document): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      if (page.visibilityState !== 'visible' && !signal.aborted) return;
      page.removeEventListener('visibilitychange', done);
      signal.removeEventListener('abort', done);
      resolve();
    };
    page.addEventListener('visibilitychange', done);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** What the follow loop reads, waits on and reports to; the page gives the browser's, tests give fakes. */
export interface Feed {
  readonly read: (after: string | undefined, signal: AbortSignal) => Promise<News | undefined>;
  readonly visible: () => boolean;
  readonly untilVisible: (signal: AbortSignal) => Promise<void>;
  readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly changed: (changes: readonly Change[]) => void;
  readonly resumed: () => void;
}

/**
 * Follows the feed until the signal aborts: it starts at the head, keeps the cursor between long polls, reports each change, backs off after a failed read, and pauses while the tab is hidden, starting again from a fresh head and reporting the pause once that head is read.
 * @param feed The reads, waits and reports.
 * @param signal Stops the loop.
 * @returns Once the signal aborted.
 */
export async function follow(feed: Feed, signal: AbortSignal): Promise<void> {
  let cursor: string | undefined;
  let failures = 0;
  let paused = false;
  while (!signal.aborted) {
    if (!feed.visible()) {
      await feed.untilVisible(signal);
      cursor = undefined;
      paused = true;
      continue;
    }
    const news = await feed.read(cursor, signal);
    if (signal.aborted) return;
    if (news === undefined) {
      failures += 1;
      await feed.sleep(backoffOf(failures), signal);
      continue;
    }
    failures = 0;
    if (news.events.length > 0) feed.changed(news.events);
    if (paused) feed.resumed();
    paused = false;
    cursor = news.cursor;
  }
}
