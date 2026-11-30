import { err, ok, type ExtensionState, type Notice, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';

/** The state key that holds the open asks of a mount. */
const key = 'asks';

/** The most open asks kept; the oldest is forgotten first. */
const maximumAsks = 100;

const OpenAsk = z.strictObject({
  thread: z.string().max(100),
  kind: z.enum(['question', 'approval']),
  id: z.string().max(200),
  people: z
    .array(z.strictObject({ name: z.string().max(200), email: z.string().max(320).nullable() }))
    .max(20),
  at: z.number(),
});

/** An ask still waiting: its thread, what it asks, who can act, and when it was last asked or reminded. */
export type OpenAsk = z.output<typeof OpenAsk>;

const Asks = z.array(OpenAsk).max(maximumAsks);

/**
 * Reads the open asks; a value of the wrong shape reads as none, since a later write replaces it.
 * @param state The mount's state.
 * @returns The asks and the version a write must name.
 */
export async function readAsks(
  state: ExtensionState,
): Promise<
  Result<{ readonly asks: readonly OpenAsk[]; readonly version: number | null }, Problem>
> {
  const entry = await state.read(key);
  if (!entry.ok) return entry;
  if (entry.value === null) return ok({ asks: [], version: null });
  const parsed = Asks.safeParse(entry.value.value);
  return ok({ asks: parsed.success ? parsed.data : [], version: entry.value.version });
}

/**
 * Changes the open asks, reading again when another writer got there first, up to three times.
 * @param state The mount's state.
 * @param change Makes the new list from the current one.
 * @returns Nothing, or the state's problem.
 */
export async function changeAsks(
  state: ExtensionState,
  change: (asks: readonly OpenAsk[]) => readonly OpenAsk[],
): Promise<Result<void, Problem>> {
  let failure: Problem | undefined;
  for (let tries = 0; tries < 3; tries += 1) {
    const current = await readAsks(state);
    if (!current.ok) return current;
    const next = change(current.value.asks).slice(-maximumAsks);
    const written = await state.write(key, next, current.value.version);
    if (written.ok) return ok(undefined);
    failure = written.error;
  }
  return failure === undefined ? ok(undefined) : err(failure);
}

/**
 * Turns a posted ask notice into the open ask that remembers it.
 * @param notice The notice, if it is an ask.
 * @param thread The thread its post returned.
 * @param now The time, in milliseconds.
 * @returns The open ask, or undefined for any other notice.
 */
export function openAskOf(notice: Notice, thread: string, now: number): OpenAsk | undefined {
  if (notice.kind !== 'ask') return undefined;
  const ask = notice.ask;
  return {
    thread,
    kind: ask.kind,
    id: ask.kind === 'question' ? ask.questionId : `${ask.approvalId}:${ask.version}`,
    people: notice.people
      .slice(0, 20)
      .map((person) => ({ name: person.name, email: person.email ?? null })),
    at: now,
  };
}

/**
 * Tells whether a posted notice closes the open asks of its thread: every update but asking again says the run stopped waiting there, as it was answered anywhere, taken, moved on or ended.
 * @param notice The notice.
 * @returns True for an update that is not asking again.
 */
export function closesAsks(notice: Notice): boolean {
  return notice.kind === 'question_update' && notice.update.kind !== 'asked_again';
}
