import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { movedText, sentence } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { moveLimit, movesLeft, type Moved, type Seen } from '../shared/state';
import { comment } from './tracker';

/** What became of a move: the jump that ends the run, or why the card cannot go there. */
type MoveOutcome = Jump<'ended', z.infer<typeof Moved>> | string;

/** Why a finding that made every move it may make stays where it is. */
export const movesSpentText = `Edgar already moved it ${moveLimit} times, the most it moves one card.`;

/**
 * Moves a finding to the project named: the other project's run starts in this step's own transaction, carrying one more move, the card hears where it went, and this run ends done. A project the finding cannot go to, which includes every project that ran it, and a finding that already made `moveLimit` moves, are not moved, so no finding goes round.
 * @param ports The ports.
 * @param context The step's context, whose transaction the run and the comment join.
 * @param seen The seen state, with the projects the finding can go to.
 * @param reason Why the finding belongs there.
 * @param project The project named, if any.
 * @returns The jump that ends the run, one sentence on why it cannot go there, or the failure.
 */
export async function movedTo(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reason: string,
  project: string | undefined,
): Promise<Result<MoveOutcome, CallFailure>> {
  if (!movesLeft(seen.input)) return ok(movesSpentText);
  if (project === undefined || !seen.movable.includes(project))
    return ok('It cannot be moved to the project named.');
  const hops = (seen.input.moved?.hops ?? 0) + 1;
  const input = {
    ...seen.input,
    moved: { of: context.runId, repository: seen.project.repository, reason, hops },
  };
  const started = await ports.move(context, { project, input });
  if (!started.ok) return started;
  if (!started.value) return ok(`${project} already ran it or no longer reads it.`);
  await comment(ports, context, seen, 'ended', movedText(project, reason));
  return ok(new Jump('ended', { moved: { project } }));
}

/**
 * Moves a finding to the project triage named, or, when it cannot go there, says why the card is worked here instead, so no person is asked.
 * @param ports The ports.
 * @param context The step's context, whose transaction the run and the comment join.
 * @param seen The seen state, with the projects the finding can go to.
 * @param reason Triage's reason.
 * @param project The project triage named, if any.
 * @returns The jump that ends the run, the reason to work the card here, or the failure.
 */
export async function handedOver(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reason: string,
  project: string | undefined,
): Promise<Result<MoveOutcome, CallFailure>> {
  const over = await movedTo(ports, context, seen, reason, project);
  if (!over.ok || over.value instanceof Jump) return over;
  return ok(`${sentence(reason)} ${over.value} So the card is worked here.`);
}

/** A letter, digit or underscore, which never borders a whole name. */
const nameCharacter = /[\p{L}\p{N}_]/u;

/**
 * Tells whether a text names a word whole, ignoring case: no letter, digit or underscore before it, and no letter, digit, underscore or dash after it, so `move-to-acme-cli` names `acme-cli` and `acme-cli-docs` does not.
 * @param text The text.
 * @param word The word.
 * @returns Whether the text names it.
 */
function names(text: string, word: string): boolean {
  const haystack = text.toLowerCase();
  const needle = word.toLowerCase();
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack[at - 1] ?? ' ';
    const after = haystack[at + needle.length] ?? ' ';
    if (!nameCharacter.test(before) && after !== '-' && !nameCharacter.test(after)) return true;
  }
  return false;
}

/**
 * The one project of those the card can go to that a text names whole by its exact name; none when it names none or several, so nothing is guessed.
 * @param text The text, such as a planner's decline.
 * @param places The projects the card can go to.
 * @returns The project, or undefined.
 */
export function namedPlace(text: string, places: readonly string[]): string | undefined {
  const named = places.filter((place) => names(text, place));
  return named.length === 1 ? named[0] : undefined;
}

/** The word move or moving, whole, as an option's id or label says it. */
const movesWord = /\bmov(?:e|ing)\b/i;

/**
 * The one project the card can go to that a text says to move it to: it names a move and exactly one of those projects.
 * @param text The text, such as an option's id and label.
 * @param places The projects the card can go to.
 * @returns The project, or undefined.
 */
export function moveNamed(text: string, places: readonly string[]): string | undefined {
  return movesWord.test(text) ? namedPlace(text, places) : undefined;
}
