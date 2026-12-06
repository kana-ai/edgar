import {
  err,
  ok,
  type ExtensionState,
  type LiveQuestion,
  type LiveQuestions,
  type Notice,
  type Problem,
  type Result,
} from '@edgar/core';
import { z } from 'zod';

/** The state key that holds the open asks of a mount. */
const key = 'asks';

/** The most open asks kept; the oldest is forgotten first. shortcut: while the channel does not listen, answered questions stay kept and can push out an older live one; raise it once a mount nears 100 open asks. */
const maximumAsks = 100;

const OpenAsk = z.strictObject({
  thread: z.string().max(100),
  kind: z.enum(['question', 'approval']),
  id: z.string().max(200),
  people: z
    .array(
      z.strictObject({
        name: z.string().max(200),
        email: z.string().max(320).nullable(),
        chatUser: z.string().max(40).optional(),
        emails: z.array(z.string().max(320)).max(10).optional(),
      }),
    )
    .max(20),
  at: z.number(),
});

/** An ask still waiting: its thread, what it asks, who can act with the chat account and addresses EDGAR knows for each, and when it was last asked or reminded. */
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
    people: notice.people.slice(0, 20).map((person) => ({
      name: person.name,
      email: person.email ?? null,
      ...(person.chatUser === undefined ? {} : { chatUser: person.chatUser }),
      ...(person.emails === undefined ? {} : { emails: person.emails.slice(0, 10) }),
    })),
    at: now,
  };
}

/**
 * Tells whether a posted notice closes an open ask of its thread: the run ending or being taken closes every ask, and an answer closes an approval but no question, since the wait may refuse the answer; a question then closes once the host says it is closed.
 * @param notice The notice.
 * @param ask The open ask.
 * @returns True when it closes the ask.
 */
export function closesAsk(notice: Notice, ask: OpenAsk): boolean {
  if (notice.kind !== 'question_update') return false;
  const { kind } = notice.update;
  return kind === 'ended' || kind === 'taken' || (kind === 'answered' && ask.kind === 'approval');
}

/** How the questions a pass or a reply looked at stand, by id; null for one that is closed. */
export type Standing = ReadonlyMap<string, LiveQuestion | null>;

/**
 * Asks the host how the kept questions stand; approvals are never asked about, and a host that cannot tell of any knows none.
 * @param asks The open asks.
 * @param live The host's lookup, if it has one.
 * @returns How each question stands, or why the host could not tell.
 */
export async function standingOf(
  asks: readonly OpenAsk[],
  live: LiveQuestions | undefined,
): Promise<Result<Standing, Problem>> {
  const ids = asks.filter((ask) => ask.kind === 'question').map((ask) => ask.id);
  if (live === undefined || ids.length === 0) return ok(new Map());
  const found = await live(ids);
  if (!found.ok) return found;
  return ok(new Map(ids.map((id) => [id, found.value.get(id) ?? null])));
}

/**
 * Tells whether the host says an ask is closed: only a question it was asked about can be.
 * @param ask The open ask.
 * @param standing How the questions stand.
 * @returns True when it is closed for good.
 */
export function isClosed(ask: OpenAsk, standing: Standing): boolean {
  return ask.kind === 'question' && standing.get(ask.id) === null;
}
