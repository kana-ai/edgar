import { sessionSilent, stepTimedOut } from './failure';
import type { RuntimeEvent } from './types';

/** Resolves after a number of milliseconds, or as soon as the signal aborts; injected, so a test moves a clock of its own instead of sleeping. */
export type Wait = (milliseconds: number, signal: AbortSignal) => Promise<void>;

/** How long a session may send no event before its turn stops: 30 minutes. */
const silenceMinutes = 30;

/** The watch over one turn: the runtime and step a failure names, the step's timeout in minutes, and the clock it waits on. */
export interface TurnWatch {
  readonly runtime: string;
  readonly step: string;
  readonly timeoutMinutes: number;
  readonly wait: Wait;
}

/** Which limit a turn reached. */
type Alarm = 'silent' | 'late';

/**
 * Waits on the real clock.
 * @param milliseconds How long.
 * @param signal Ends the wait early and clears its timer.
 * @returns Once the time passed or the signal aborted.
 */
export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, milliseconds);
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      resolve();
    },
    { once: true },
  );
  return promise;
}

/**
 * Names a limit once its minutes pass.
 * @param watch The watch, for its clock.
 * @param minutes The limit.
 * @param name The limit's name.
 * @param signal Clears the wait.
 * @returns The name, once the minutes passed.
 */
function alarm(
  watch: TurnWatch,
  minutes: number,
  name: Alarm,
  signal: AbortSignal,
): Promise<Alarm> {
  return watch.wait(minutes * 60_000, signal).then(() => name);
}

/**
 * Builds the end of a turn that reached a limit: silence fails it for a retry, the step's timeout ends it at its deadline.
 * @param watch The watch.
 * @param name The limit reached.
 * @returns The turn's end.
 */
function ending(watch: TurnWatch, name: Alarm): RuntimeEvent {
  return name === 'silent'
    ? {
        type: 'turn.ended',
        outcome: 'failed',
        failure: sessionSilent(watch.runtime, silenceMinutes),
      }
    : {
        type: 'turn.ended',
        outcome: 'deadline',
        failure: stepTimedOut(watch.runtime, watch.step, watch.timeoutMinutes),
      };
}

/**
 * Passes on what a stopped turn still yields, then ends it with the limit's end in place of its own.
 * @param pending The next event, already asked for.
 * @param events The turn.
 * @param last The limit's end.
 * @returns The events.
 */
async function* drain(
  pending: Promise<IteratorResult<RuntimeEvent>>,
  events: AsyncIterator<RuntimeEvent>,
  last: RuntimeEvent,
): AsyncGenerator<RuntimeEvent> {
  for (let next = await pending; next.done !== true; next = await events.next())
    if (next.value.type !== 'turn.ended') yield next.value;
  yield last;
}

/**
 * Watches one turn: a session that sends no event for 30 minutes, or a turn that runs past its step's timeout, is stopped through its signal, and its turn ends with `error_runtime_silent`, temporary and internal so a retry spends one of the step's attempts, or `error_runtime_timed_out` at the deadline; the silence is counted while the turn is awaited, not while its events are journaled.
 * @param turn Starts the session's turn on the signal it must honour.
 * @param watch The runtime, the step, its timeout and the clock.
 * @param signal Cancels the turn.
 * @returns The turn's events, ending as the turn ends or with the limit's end.
 */
export async function* watchTurn(
  turn: (signal: AbortSignal) => AsyncIterable<RuntimeEvent>,
  watch: TurnWatch,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent> {
  const stop = new AbortController();
  const done = new AbortController();
  const events = turn(AbortSignal.any([signal, stop.signal]))[Symbol.asyncIterator]();
  const late = alarm(watch, watch.timeoutMinutes, 'late', done.signal);
  for (let pending = events.next(); ; pending = events.next()) {
    const quiet = new AbortController();
    const next = await Promise.race([
      pending,
      late,
      alarm(watch, silenceMinutes, 'silent', quiet.signal),
    ]);
    quiet.abort();
    if (typeof next === 'string') {
      stop.abort();
      done.abort();
      yield* drain(pending, events, ending(watch, next));
      return;
    }
    if (next.done !== true) yield next.value;
    if (next.done === true || next.value.type === 'turn.ended') {
      done.abort();
      return;
    }
  }
}
