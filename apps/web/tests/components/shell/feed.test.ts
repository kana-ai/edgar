import { describe, expect, test } from 'bun:test';
import {
  backoffOf,
  follow,
  limited,
  readNews,
  untilVisible,
  watchOf,
  type Change,
  type Feed,
  type News,
} from '#web/components/shell/feed';

const shown = '0190c2a0-0000-7000-8000-000000000001';
const other = '0190c2a0-0000-7000-8000-000000000002';
const changes: readonly Change[] = [
  { kind: 'run', runId: shown, version: 3 },
  { kind: 'run', runId: other, version: 1 },
  { kind: 'config', generationHash: 'abc' },
  { kind: 'members' },
];

/**
 * Lists which of the sample changes leave the page at an address stale.
 * @param pathname The address's path.
 * @returns The stale-making changes by name, or null for a page no change touches.
 */
function staleOn(pathname: string): string[] | null {
  const watch = watchOf(pathname);
  if (watch === undefined) return null;
  return changes
    .filter(watch)
    .map((change) => (change.kind === 'run' ? change.runId : change.kind));
}

/**
 * Builds a fake clock whose timers run when the test moves time forward.
 * @returns The timers, and a way to move time forward.
 */
function fakeTimers() {
  let time = 0;
  const pending = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    now: () => time,
    after: (milliseconds: number, run: () => void) => {
      const entry = { at: time + milliseconds, run };
      pending.add(entry);
      return () => {
        pending.delete(entry);
      };
    },
    advance: (milliseconds: number) => {
      time += milliseconds;
      for (const entry of pending) {
        if (entry.at > time) continue;
        pending.delete(entry);
        entry.run();
      }
    },
  };
}

/**
 * Builds a fake feed that answers each read from a script, hides the tab when a step says so, and stops the loop when the script runs out.
 * @param script Each read's answer, undefined for a failed read, and whether the tab hides with it.
 * @param controller Aborted when the script runs out.
 * @returns The feed, and the log of what the loop did.
 */
function scripted(
  script: readonly { readonly news: News | undefined; readonly hide?: boolean }[],
  controller: AbortController,
) {
  const log: string[] = [];
  const steps = [...script];
  let visible = true;
  const feed: Feed = {
    read: async (after) => {
      log.push(`read ${after ?? 'head'}`);
      const step = steps.shift();
      if (step === undefined) controller.abort();
      if (step?.hide === true) visible = false;
      return step?.news;
    },
    visible: () => visible,
    untilVisible: async () => {
      log.push('hidden');
      visible = true;
    },
    sleep: async (milliseconds) => {
      log.push(`sleep ${milliseconds}`);
    },
    changed: (found) => {
      log.push(`changed ${found.length}`);
    },
    resumed: () => {
      log.push('resumed');
    },
  };
  return { feed, log };
}

describe('watchOf', () => {
  test('a run page watches its own run, on the run and its answer page', () => {
    expect([staleOn(`/runs/${shown}`), staleOn(`/runs/${shown}/answer`)]).toEqual([
      [shown],
      [shown],
    ]);
  });

  test('Home, Runs, Errors and a feeder watch every run, Settings the configuration and members, Integrations the configuration', () => {
    expect({
      home: staleOn('/'),
      runs: staleOn('/runs'),
      errors: staleOn('/errors'),
      feeder: staleOn('/integrations/feeders/uptimerobot'),
      settings: staleOn('/settings'),
      integrations: staleOn('/integrations'),
    }).toEqual({
      home: [shown, other],
      runs: [shown, other],
      errors: [shown, other],
      feeder: [shown, other],
      settings: ['config', 'members'],
      integrations: ['config'],
    });
  });

  test('a page no change touches watches nothing', () => {
    expect([
      staleOn('/usage'),
      staleOn('/chat'),
      staleOn('/runs/a/b'),
      staleOn('/integrations/feeders/a/b'),
    ]).toEqual([null, null, null, null]);
  });
});

describe('limited', () => {
  test('runs at once, then at most once a second, joining requests made while one waits', () => {
    const timers = fakeTimers();
    let runs = 0;
    const refresh = limited(
      () => {
        runs += 1;
      },
      1000,
      timers,
    );
    refresh.request();
    timers.advance(0);
    timers.advance(200);
    refresh.request();
    refresh.request();
    timers.advance(799);
    const before = runs;
    timers.advance(1);
    expect({ before, after: runs }).toEqual({ before: 1, after: 2 });
  });

  test('starts no run while the last one is still landing, then runs once more after it lands', async () => {
    const timers = fakeTimers();
    let runs = 0;
    let land = (): void => undefined;
    const refresh = limited(
      () => {
        runs += 1;
        return new Promise<void>((resolve) => {
          land = resolve;
        });
      },
      1000,
      timers,
    );
    refresh.request();
    timers.advance(0);
    refresh.request();
    timers.advance(5000);
    const landing = runs;
    land();
    await Promise.resolve();
    timers.advance(0);
    expect({ landing, landed: runs }).toEqual({ landing: 1, landed: 2 });
  });

  test('drops a waiting run on cancel', () => {
    const timers = fakeTimers();
    let runs = 0;
    const refresh = limited(
      () => {
        runs += 1;
      },
      1000,
      timers,
    );
    refresh.request();
    refresh.cancel();
    timers.advance(5000);
    expect(runs).toBe(0);
  });
});

describe('follow', () => {
  test('keeps the cursor between reads and reports each change', async () => {
    const controller = new AbortController();
    const { feed, log } = scripted(
      [{ news: { cursor: 'c1', events: [] } }, { news: { cursor: 'c2', events: [...changes] } }],
      controller,
    );
    await follow(feed, controller.signal);
    expect(log).toEqual(['read head', 'read c1', 'changed 4', 'read c2']);
  });

  test('pauses while the tab is hidden, then starts from a fresh head and reports the pause', async () => {
    const controller = new AbortController();
    const { feed, log } = scripted(
      [
        { news: { cursor: 'c1', events: [] } },
        { news: { cursor: 'c2', events: [] }, hide: true },
        { news: { cursor: 'c3', events: [] } },
      ],
      controller,
    );
    await follow(feed, controller.signal);
    expect(log).toEqual(['read head', 'read c1', 'hidden', 'read head', 'resumed', 'read c3']);
  });

  test('backs off from one second, doubling to thirty, and starts over after a good read', async () => {
    const controller = new AbortController();
    const failures = Array.from({ length: 7 }, () => ({ news: undefined }));
    const { feed, log } = scripted(
      [...failures, { news: { cursor: 'c1', events: [] } }, { news: undefined }],
      controller,
    );
    await follow(feed, controller.signal);
    expect(log.filter((line) => line.startsWith('sleep'))).toEqual(
      [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 1000].map((wait) => `sleep ${wait}`),
    );
    expect(backoffOf(100)).toBe(30_000);
  });

  test('stops at once when aborted during a read, reading and reporting nothing more', async () => {
    const controller = new AbortController();
    const log: string[] = [];
    const feed: Feed = {
      read: (after, signal) => {
        log.push(`read ${after ?? 'head'}`);
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            resolve({ cursor: 'late', events: [...changes] });
          });
        });
      },
      visible: () => true,
      untilVisible: async () => undefined,
      sleep: async () => undefined,
      changed: () => {
        log.push('changed');
      },
      resumed: () => {
        log.push('resumed');
      },
    };
    const following = follow(feed, controller.signal);
    controller.abort();
    await following;
    expect(log).toEqual(['read head']);
  });
});

describe('readNews', () => {
  /**
   * Builds a fake fetch that answers every read alike and keeps the addresses it was asked for.
   * @param answer Gives the answer, or fails the read.
   * @returns The fetch, and the addresses asked for.
   */
  function answering(answer: () => Promise<Response>) {
    const asked: string[] = [];
    const request = async (input: string) => {
      asked.push(input);
      return answer();
    };
    return { request, asked };
  }

  test('reads the head at once and waits up to 25 seconds after a cursor', async () => {
    const news: News = { cursor: '42', events: [...changes] };
    const { request, asked } = answering(async () => Response.json(news));
    const signal = new AbortController().signal;
    expect(await readNews(undefined, signal, request)).toEqual(news);
    expect(await readNews('41', signal, request)).toEqual(news);
    expect(asked).toEqual(['/api/events?wait=0', '/api/events?wait=25&after=41']);
  });

  test('gives nothing for a refused answer, a failed fetch or a body that is not news', async () => {
    const signal = new AbortController().signal;
    const refused = answering(async () => new Response(null, { status: 401 }));
    const failed = answering(async () => Promise.reject(new Error('offline')));
    const garbled = answering(async () => new Response('not json'));
    const wrong = answering(async () => Response.json({ cursor: 'x', events: [] }));
    for (const fake of [refused, failed, garbled, wrong]) {
      expect(await readNews('1', signal, fake.request)).toBeUndefined();
    }
  });
});

/** A tab whose visibility the test sets. */
class FakePage extends EventTarget {
  visibilityState: DocumentVisibilityState = 'hidden';

  /**
   * Shows or hides the tab and says so, as the browser does.
   * @param state The new visibility.
   */
  show(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('untilVisible', () => {
  test('waits while the tab stays hidden and resolves once it is shown', async () => {
    const page = new FakePage();
    let shown = false;
    const waiting = untilVisible(new AbortController().signal, page).then(() => {
      shown = true;
    });
    page.show('hidden');
    await Promise.resolve();
    expect(shown).toBe(false);
    page.show('visible');
    await waiting;
    expect(shown).toBe(true);
  });

  test('resolves at once when the signal aborts while the tab is hidden', async () => {
    const page = new FakePage();
    const controller = new AbortController();
    const waiting = untilVisible(controller.signal, page);
    controller.abort();
    expect(await waiting).toBeUndefined();
  });
});
