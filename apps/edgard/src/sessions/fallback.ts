import { err, ok, type ProviderError, type Result } from '@edgar/core';
import type { Answered } from '@edgar/engine';
import type { RuntimeEvent, SessionHandle, TurnInput } from '@edgar/runtime';

/** The failures another model may not have: the provider refused the sign-in, limits requests, is overloaded, or the model refused the task under its usage policy. */
const modelFailures: ReadonlySet<string> = new Set([
  'error_runtime_unauthenticated',
  'error_runtime_rate_limited',
  'error_runtime_overloaded',
  'error_runtime_refused',
]);

/** What a session starts on: the agent's model, its fallback model when it may fall back, and how one runtime session starts on a model. */
export interface Models {
  readonly main: string;
  readonly fallback: string | undefined;
  readonly launch: (model: string) => Promise<Result<SessionHandle, ProviderError>>;
}

/** A started session and the model that answered it so far. */
export interface Started {
  readonly handle: SessionHandle;
  readonly answered: () => Answered;
}

/** The session a handle plays its turns on, which the fallback replaces once. */
interface Current {
  handle: SessionHandle;
  answered: Answered;
  turns: number;
}

/**
 * Says the main model failed and its fallback failed too, keeping the main model's failure, so its code and retry still decide.
 * @param original The main model's failure.
 * @param fallback The fallback model.
 * @param second The fallback model's failure.
 * @returns The main model's failure, naming both models.
 */
function bothFailed(
  original: ProviderError,
  fallback: { readonly main: string; readonly fallback: string },
  second: ProviderError,
): ProviderError {
  const said = `Model ${fallback.main} failed with ${original.code}, and its fallback ${fallback.fallback} failed with ${second.code}.`;
  return { ...original, message: `${original.message} ${said}` };
}

/**
 * Plays a turn on the fallback model after the main model failed it: the fallback replaces the main session, which is disposed.
 * @param models The models and the launcher.
 * @param current The session the turns play on.
 * @param original The main model's failure.
 * @param turn The turn's input and signal.
 * @yields The fallback's events, its failure reported as the main model's.
 */
async function* fallbackTurn(
  models: Models & { readonly fallback: string },
  current: Current,
  original: ProviderError,
  turn: { readonly input: TurnInput; readonly signal: AbortSignal },
): AsyncIterable<RuntimeEvent> {
  const started = await models.launch(models.fallback);
  if (!started.ok) {
    yield {
      type: 'turn.ended',
      outcome: 'failed',
      failure: bothFailed(original, models, started.error),
    };
    return;
  }
  await current.handle[Symbol.asyncDispose]();
  current.handle = started.value;
  current.answered = { model: models.fallback, fallback: true };
  for await (const event of started.value.turn(turn.input, turn.signal))
    yield event.type === 'turn.ended' && event.failure !== undefined
      ? { ...event, failure: bothFailed(original, models, event.failure) }
      : event;
}

/**
 * Plays one turn; a first turn the main model fails, before it wrote or asked for anything, for a reason another model may not have, plays once more on the fallback model.
 * @param models The models and the launcher.
 * @param current The session the turns play on.
 * @param input The turn's input.
 * @param signal Cancels the turn.
 * @yields The turn's events.
 */
async function* turnOf(
  models: Models,
  current: Current,
  input: TurnInput,
  signal: AbortSignal,
): AsyncIterable<RuntimeEvent> {
  const { fallback } = models;
  const first = current.turns === 0;
  current.turns += 1;
  let acted = false;
  for await (const event of current.handle.turn(input, signal)) {
    if (event.type === 'model.text' || event.type === 'tool.requested') acted = true;
    const failure = event.type === 'turn.ended' ? event.failure : undefined;
    if (
      first &&
      !acted &&
      fallback !== undefined &&
      failure !== undefined &&
      modelFailures.has(failure.code)
    ) {
      yield* fallbackTurn({ ...models, fallback }, current, failure, { input, signal });
      return;
    }
    yield event;
  }
}

/**
 * Wraps the session that started, so its turns can fall back once.
 * @param models The models and the launcher.
 * @param handle The runtime session.
 * @param answered The model it runs, and whether it is the fallback, which then never falls back again.
 * @returns The session and the model that answered it.
 */
function watched(models: Models, handle: SessionHandle, answered: Answered): Started {
  const current: Current = { handle, answered, turns: answered.fallback ? 1 : 0 };
  return {
    handle: {
      id: handle.id,
      turn: (input, signal) => turnOf(models, current, input, signal),
      [Symbol.asyncDispose]: () => current.handle[Symbol.asyncDispose](),
    },
    answered: () => current.answered,
  };
}

/**
 * Starts a session on the agent's model, and once on its fallback model when the start or the first turn fails because of the model: unavailable, rate limited, or its sign-in refused, read from the failure's code; any other failure stays as it is.
 * @param models The agent's model, its fallback model or undefined when it may not fall back, and the launcher.
 * @returns The session and the model that answered it, or the start failure, naming both models when the fallback failed too.
 */
export async function startWithFallback(models: Models): Promise<Result<Started, ProviderError>> {
  const { main, fallback } = models;
  const first = await models.launch(main);
  if (first.ok) return ok(watched(models, first.value, { model: main, fallback: false }));
  if (fallback === undefined || !modelFailures.has(first.error.code)) return err(first.error);
  const second = await models.launch(fallback);
  if (!second.ok) return err(bothFailed(first.error, { main, fallback }, second.error));
  return ok(watched(models, second.value, { model: fallback, fallback: true }));
}
