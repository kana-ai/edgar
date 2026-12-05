/** How many code searches GitHub allows one account a minute. */
export const searchesPerMinute = 10;

/** The window GitHub counts code searches in, in milliseconds. */
const windowMilliseconds = 60_000;

/** The most answers one mount keeps; past it the oldest goes first. */
const answerLimit = 500;

/** What one mount remembers of its code searches: when each search in the window was sent, until when GitHub said to wait, and each answer by its query. */
export interface SearchMemory<Answer> {
  readonly sent: number[];
  readonly answers: Map<string, Answer>;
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
 * Keeps an answer for its query for the life of the process, dropping the oldest past the limit.
 * @param memory The mount's memory.
 * @param query The query.
 * @param answer The answer.
 */
export function keep<Answer>(memory: SearchMemory<Answer>, query: string, answer: Answer): void {
  memory.answers.set(query, answer);
  const [oldest] = memory.answers.keys();
  if (memory.answers.size > answerLimit && oldest !== undefined) memory.answers.delete(oldest);
}
