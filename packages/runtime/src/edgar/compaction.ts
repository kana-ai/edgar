import { err, ok, type Result } from '@edgar/core';

/** One finished turn: the user's message, the steps in between, and the final reply. */
export interface Turn {
  readonly user: string;
  readonly steps: readonly string[];
  readonly reply: string;
}

/** One message of the compacted history. */
export interface HistoryMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/**
 * Compacts finished turns with our own summary: every turn is saved as a searchable record first, then one summary call replaces the steps; user messages and final replies stay verbatim.
 * @param turns The finished turns, oldest first.
 * @param save Saves one turn as a `turn` memory.
 * @param summarize The one summary call.
 * @returns The compacted history, or the first failure, in which case nothing is compacted.
 */
export async function compact<E>(
  turns: readonly Turn[],
  save: (turn: Turn) => Promise<Result<void, E>>,
  summarize: (steps: string) => Promise<Result<string, E>>,
): Promise<Result<readonly HistoryMessage[], E>> {
  for (const turn of turns) {
    const saved = await save(turn);
    if (!saved.ok) return saved;
  }
  const steps = turns.flatMap((turn, index) =>
    turn.steps.map((step) => `[turn ${index + 1}] ${step}`),
  );
  const summary = await summarize(steps.join('\n'));
  if (!summary.ok) return err(summary.error);
  const verbatim = turns.flatMap((turn): HistoryMessage[] => [
    { role: 'user', content: turn.user },
    { role: 'assistant', content: turn.reply },
  ]);
  return ok([
    { role: 'user', content: `Summary of the work so far:\n${summary.value}` },
    ...verbatim,
  ]);
}
