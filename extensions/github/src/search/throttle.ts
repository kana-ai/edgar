/** How many code searches GitHub allows one account a minute. */
export const searchesPerMinute = 10;

/** The window GitHub counts code searches in, in milliseconds. */
const windowMilliseconds = 60_000;

/** The most answers one mount keeps; past it the oldest goes first. */
const answerLimit = 500;

/** How long an answer is kept, in milliseconds, so a file pushed or indexed since is found within it. */
const answerMilliseconds = 600_000;

/** What one mount remembers of its code searches: when each search in the window was sent, until when GitHub said to wait, and each answer by its query with when it came. */
export interface SearchMemory<Answer> {
  readonly sent: number[];
  readonly answers: Map<string, { readonly answer: Answer; readonly at: number }>;
  until: number;
}

/**
 * Starts the memory of a mount that has searched nothing yet.
 * @returns The empty memory.
 */
export function freshMemory<Answer>(): SearchMemory<Answer> {
  return { sent: [], answers: new Map(), until: 0 };
}

/**
 * Takes a place in the window for one search, unless GitHub said to wait or the window is full.
 * @param memory The mount's memory, which records the search when it may be sent.
 * @param now The time now, in milliseconds.
 * @returns 0 when the search may be sent now, else the whole seconds until it may.
 */
export function placeIn<Answer>(memory: SearchMemory<Answer>, now: number): number {
  const recent = memory.sent.filter((at) => now - at < windowMilliseconds);
  memory.sent.splice(0, memory.sent.length, ...recent);
  const [oldest] = recent;
  const free =
    recent.length < searchesPerMinute || oldest === undefined ? now : oldest + windowMilliseconds;
  const at = Math.max(free, memory.until);
  if (at > now) return Math.ceil((at - now) / 1000);
  memory.sent.push(now);
  return 0;
}

/**
 * Keeps an answer for its query for ten minutes, dropping the oldest past the limit.
 * @param memory The mount's memory.
 * @param query The query.
 * @param answer The answer.
 * @param now The time now, in milliseconds.
 */
export function keep<Answer>(
  memory: SearchMemory<Answer>,
  query: string,
  answer: Answer,
  now: number,
): void {
  memory.answers.set(query, { answer, at: now });
  const [oldest] = memory.answers.keys();
  if (memory.answers.size > answerLimit && oldest !== undefined) memory.answers.delete(oldest);
}

/**
 * Reads the answer kept for a query, forgetting it once it is ten minutes old.
 * @param memory The mount's memory.
 * @param query The query.
 * @param now The time now, in milliseconds.
 * @returns The answer, or undefined when none is kept or it expired.
 */
export function recall<Answer>(
  memory: SearchMemory<Answer>,
  query: string,
  now: number,
): Answer | undefined {
  const kept = memory.answers.get(query);
  if (kept === undefined || now - kept.at < answerMilliseconds) return kept?.answer;
  memory.answers.delete(query);
  return undefined;
}
