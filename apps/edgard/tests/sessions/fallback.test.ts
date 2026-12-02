import { describe, expect, test } from 'bun:test';
import {
  err,
  ok,
  sessionId as sessionIdSchema,
  type ProviderError,
  type Result,
} from '@edgar/core';
import {
  runtimeFailure,
  type RuntimeErrorCode,
  type RuntimeEvent,
  type SessionHandle,
} from '@edgar/runtime';
import { startWithFallback } from '../../src/sessions/fallback';

const sessionId = sessionIdSchema.parse('5f0e2d1c-3b4a-4968-8776-655443322110');
const signal = new AbortController().signal;
const main = 'claude-sonnet-5-5';
const spare = 'claude-haiku-5-5';

/**
 * Builds a runtime failure of a code.
 * @param code The code.
 * @returns The failure.
 */
function failure(
  code: Extract<
    RuntimeErrorCode,
    | 'error_runtime_overloaded'
    | 'error_runtime_rate_limited'
    | 'error_runtime_unauthenticated'
    | 'error_runtime_context_too_long'
    | 'error_runtime_refused'
  >,
): ProviderError {
  return runtimeFailure(code, {
    runtime: 'codex',
    operation: 'turn',
    retry: 'permanent',
    progress: 'refused',
    vendorCode: undefined,
    cause: undefined,
  });
}

/**
 * Ends a turn as failed.
 * @param cause The failure.
 * @returns The event.
 */
function failed(cause: ProviderError): RuntimeEvent {
  return { type: 'turn.ended', outcome: 'failed', failure: cause };
}

const answer: readonly RuntimeEvent[] = [
  { type: 'model.text', text: 'Reviewed.' },
  { type: 'turn.ended', outcome: 'completed' },
];

/** What the fake launcher started and disposed. */
interface Seen {
  readonly launched: string[];
  readonly disposed: string[];
}

/**
 * Builds a launcher whose sessions play, turn after turn, the events listed for their model.
 * @param turns Each model's turns, or the failure its start gives.
 * @returns The launcher and what it saw.
 */
function launcher(
  turns: Readonly<Record<string, readonly (readonly RuntimeEvent[])[] | ProviderError>>,
): {
  readonly launch: (model: string) => Promise<Result<SessionHandle, ProviderError>>;
  readonly seen: Seen;
} {
  const seen: Seen = { launched: [], disposed: [] };
  const launch = (model: string): Promise<Result<SessionHandle, ProviderError>> => {
    seen.launched.push(model);
    const plan = turns[model] ?? [];
    if ('code' in plan) return Promise.resolve(err(plan));
    let played = 0;
    const handle: SessionHandle = {
      id: sessionId,
      turn: () => {
        const events = plan[played] ?? [];
        played += 1;
        return (async function* () {
          yield* events;
        })();
      },
      [Symbol.asyncDispose]: () => {
        seen.disposed.push(model);
        return Promise.resolve();
      },
    };
    return Promise.resolve(ok(handle));
  };
  return { launch, seen };
}

/**
 * Plays one turn of a handle.
 * @param handle The session.
 * @returns Its events.
 */
async function play(handle: SessionHandle): Promise<readonly RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of handle.turn({ message: 'Review.', context: '' }, signal))
    events.push(event);
  return events;
}

describe('startWithFallback', () => {
  test('plays the first turn again on the fallback model when the main model is unavailable, and names the model that answered', async () => {
    const { launch, seen } = launcher({
      [main]: [[failed(failure('error_runtime_overloaded'))]],
      [spare]: [answer],
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual(answer);
    expect(started.value.answered()).toEqual({ model: spare, fallback: true });
    expect(seen).toEqual({ launched: [main, spare], disposed: [main] });
    await started.value.handle[Symbol.asyncDispose]();
    expect(seen.disposed).toEqual([main, spare]);
  });

  test('plays the turn again on the fallback model when the main model refuses the task', async () => {
    const { launch, seen } = launcher({
      [main]: [[failed(failure('error_runtime_refused'))]],
      [spare]: [answer],
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual(answer);
    expect(started.value.answered()).toEqual({ model: spare, fallback: true });
    expect(seen.launched).toEqual([main, spare]);
  });

  test('falls back when the sign-in of the main model is refused at start', async () => {
    const { launch, seen } = launcher({
      [main]: failure('error_runtime_unauthenticated'),
      [spare]: [answer],
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual(answer);
    expect([seen.launched, started.value.answered()]).toEqual([
      [main, spare],
      { model: spare, fallback: true },
    ]);
  });

  test('falls back on a rate limit in the first turn', async () => {
    const { launch, seen } = launcher({
      [main]: [[failed(failure('error_runtime_rate_limited'))]],
      [spare]: [answer],
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual(answer);
    expect(seen.launched).toEqual([main, spare]);
  });

  test("keeps a failure that is not the model's, and starts no fallback", async () => {
    const tooLong = failed(failure('error_runtime_context_too_long'));
    const { launch, seen } = launcher({ [main]: [[tooLong]], [spare]: [answer] });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual([tooLong]);
    expect([seen.launched, started.value.answered()]).toEqual([
      [main],
      { model: main, fallback: false },
    ]);
  });

  test('keeps an agent with no fallback model as it was', async () => {
    const overloaded = failed(failure('error_runtime_overloaded'));
    const { launch, seen } = launcher({ [main]: [[overloaded]] });
    const started = await startWithFallback({ main, fallback: undefined, launch });
    if (!started.ok) throw new Error(started.error.code);
    expect(await play(started.value.handle)).toEqual([overloaded]);
    expect(seen.launched).toEqual([main]);
  });

  test('falls back on the first turn only, and not once the main model has answered in it', async () => {
    const overloaded = failed(failure('error_runtime_overloaded'));
    const later = launcher({ [main]: [answer, [overloaded]], [spare]: [answer] });
    const second = await startWithFallback({ main, fallback: spare, launch: later.launch });
    if (!second.ok) throw new Error(second.error.code);
    await play(second.value.handle);
    expect(await play(second.value.handle)).toEqual([overloaded]);
    const partial: readonly RuntimeEvent[] = [{ type: 'model.text', text: 'Half' }, overloaded];
    const midway = launcher({ [main]: [partial], [spare]: [answer] });
    const first = await startWithFallback({ main, fallback: spare, launch: midway.launch });
    if (!first.ok) throw new Error(first.error.code);
    expect(await play(first.value.handle)).toEqual(partial);
    expect([later.seen.launched, midway.seen.launched]).toEqual([[main], [main]]);
  });

  test('reports the original failure, naming both models, when the fallback fails too', async () => {
    const { launch, seen } = launcher({
      [main]: [[failed(failure('error_runtime_overloaded'))]],
      [spare]: [[failed(failure('error_runtime_rate_limited'))]],
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    if (!started.ok) throw new Error(started.error.code);
    const ended = (await play(started.value.handle)).at(-1);
    const reported = ended?.type === 'turn.ended' ? ended.failure : undefined;
    expect(reported?.code).toBe('error_runtime_overloaded');
    expect([reported?.message.includes(main), reported?.message.includes(spare)]).toEqual([
      true,
      true,
    ]);
    expect(seen.launched).toEqual([main, spare]);
  });

  test('reports the original start failure, naming both models, when the fallback cannot start either', async () => {
    const { launch } = launcher({
      [main]: failure('error_runtime_unauthenticated'),
      [spare]: failure('error_runtime_unauthenticated'),
    });
    const started = await startWithFallback({ main, fallback: spare, launch });
    const reported = started.ok ? undefined : started.error;
    expect(reported?.code).toBe('error_runtime_unauthenticated');
    expect([reported?.message.includes(main), reported?.message.includes(spare)]).toEqual([
      true,
      true,
    ]);
  });
});
