import { describe, expect, test } from 'bun:test';
import { stopped } from '../../src/port/process';
import type { RuntimeEvent } from '../../src/port/types';
import { watchTurn, type TurnWatch, type Wait } from '../../src/port/watchdog';

const minute = 60_000;

const never = new Date(8_640_000_000_000_000);

/** A clock the test moves by hand: each wait resolves once the clock passes its end or its signal aborts, and never on its own. */
interface FakeClock {
  readonly wait: Wait;
  readonly now: () => number;
  readonly advance: (milliseconds: number) => Promise<void>;
}

/**
 * Lets every promise the turn is waiting on run, without moving any clock.
 * @returns Once the pending callbacks ran.
 */
function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  return promise;
}

/**
 * Builds a fake clock that starts at zero.
 * @returns The clock.
 */
function fakeClock(): FakeClock {
  const timers: { readonly at: number; readonly resolve: () => void }[] = [];
  const state = { now: 0 };
  return {
    now: () => state.now,
    wait: (milliseconds, signal) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      timers.push({ at: state.now + milliseconds, resolve });
      signal.addEventListener('abort', () => resolve(), { once: true });
      return promise;
    },
    advance: async (milliseconds) => {
      await settle();
      state.now += milliseconds;
      for (const timer of timers.filter((entry) => entry.at <= state.now)) timer.resolve();
      await settle();
    },
  };
}

/**
 * Plays a turn under the watchdog and keeps what it yields as it arrives.
 * @param turn The session's turn.
 * @param watch The watch.
 * @returns The events so far and whether the turn has ended.
 */
function play(
  turn: (signal: AbortSignal) => AsyncIterable<RuntimeEvent>,
  watch: TurnWatch,
): { readonly events: RuntimeEvent[]; readonly ended: Promise<void> } {
  const events: RuntimeEvent[] = [];
  const ended = (async () => {
    for await (const event of watchTurn(turn, watch, new AbortController().signal))
      events.push(event);
  })();
  return { events, ended };
}

/**
 * A session that says one thing, then falls silent until its turn is stopped.
 * @param signal Stops the turn.
 * @returns The events.
 */
async function* silent(signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
  yield { type: 'model.text', text: 'working' };
  await stopped(signal);
  yield { type: 'turn.ended', outcome: 'cancelled' };
}

/**
 * A session that sends one event every twenty minutes of the clock, a number of times, then ends its turn.
 * @param clock The clock.
 * @param times How many events it sends, or Infinity.
 * @returns The turn.
 */
function steady(clock: FakeClock, times: number) {
  return async function* (signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    for (let sent = 0; sent < times && !signal.aborted; sent += 1) {
      await clock.wait(20 * minute, signal);
      yield { type: 'model.text', text: String(sent) };
    }
    yield { type: 'turn.ended', outcome: signal.aborted ? 'cancelled' : 'completed' };
  };
}

describe('watchTurn', () => {
  test('stops a session that falls silent at 30 minutes, as a temporary failure', async () => {
    const clock = fakeClock();
    const watch = {
      runtime: 'claude-code',
      step: 'implement',
      timeoutMinutes: 240,
      deadline: never,
      now: clock.now,
      wait: clock.wait,
    };
    const turn = play(silent, watch);
    const state = { ended: false };
    const watched = turn.ended.then(() => {
      state.ended = true;
    });
    await clock.advance(30 * minute - 1);
    expect(state.ended).toBe(false);
    await clock.advance(1);
    await watched;
    expect(state.ended).toBe(true);
    const last = turn.events.at(-1);
    expect(turn.events.map((event) => event.type)).toEqual(['model.text', 'turn.ended']);
    expect(
      last?.type === 'turn.ended'
        ? [last.outcome, last.failure?.code, last.failure?.kind, last.failure?.retry]
        : [],
    ).toEqual(['failed', 'error_runtime_silent', 'internal', 'temporary']);
  });

  test('lets a session that sends an event every twenty minutes finish its turn', async () => {
    const clock = fakeClock();
    const watch = {
      runtime: 'claude-code',
      step: 'implement',
      timeoutMinutes: 240,
      deadline: never,
      now: clock.now,
      wait: clock.wait,
    };
    const turn = play(steady(clock, 3), watch);
    for (let tick = 0; tick < 3; tick += 1) await clock.advance(20 * minute);
    await turn.ended;
    expect(turn.events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'completed' });
  });

  test("stops a turn that runs past its step's timeout, as the step's deadline", async () => {
    const clock = fakeClock();
    const watch = {
      runtime: 'claude-code',
      step: 'implement',
      timeoutMinutes: 50,
      deadline: never,
      now: clock.now,
      wait: clock.wait,
    };
    const turn = play(steady(clock, Infinity), watch);
    for (let tick = 0; tick < 2; tick += 1) await clock.advance(20 * minute);
    expect(turn.events.map((event) => event.type)).toEqual(['model.text', 'model.text']);
    await clock.advance(10 * minute);
    await turn.ended;
    const last = turn.events.at(-1);
    expect(
      last?.type === 'turn.ended' ? [last.outcome, last.failure?.code, last.failure?.retry] : [],
    ).toEqual(['deadline', 'error_runtime_timed_out', 'permanent']);
  });

  test("stops a turn at the run's deadline when it comes before its step's timeout", async () => {
    const clock = fakeClock();
    const watch = {
      runtime: 'claude-code',
      step: 'implement',
      timeoutMinutes: 240,
      deadline: new Date(45 * minute),
      now: clock.now,
      wait: clock.wait,
    };
    const turn = play(steady(clock, Infinity), watch);
    for (let tick = 0; tick < 2; tick += 1) await clock.advance(20 * minute);
    expect(turn.events.map((event) => event.type)).toEqual(['model.text', 'model.text']);
    await clock.advance(5 * minute);
    await turn.ended;
    const last = turn.events.at(-1);
    expect(last?.type === 'turn.ended' ? last.outcome : undefined).toBe('deadline');
  });

  test('stops a turn at once when the run is already past its deadline', async () => {
    const clock = fakeClock();
    await clock.advance(10 * minute);
    const watch = {
      runtime: 'claude-code',
      step: 'implement',
      timeoutMinutes: 240,
      deadline: new Date(5 * minute),
      now: clock.now,
      wait: clock.wait,
    };
    const turn = play(silent, watch);
    await clock.advance(0);
    await turn.ended;
    const last = turn.events.at(-1);
    expect(last?.type === 'turn.ended' ? last.outcome : undefined).toBe('deadline');
  });
});
