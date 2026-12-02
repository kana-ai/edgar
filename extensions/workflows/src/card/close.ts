import { problem } from '@edgar/core';
import type { Jump, LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { closeQuestion, cutAtWord, silencedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { AskOption, type Asking, type Halt, type Seen } from '../shared/state';
import type { ProposedClose } from '../verdicts/triage';
import { optionsOf, raise } from './questions';
import { halted } from './tracker';

/** The longest note a scanner is given. */
const longestNote = 2000;

/**
 * Decides to close the finding a card is in its scanner, when triage proposed it with facts that checked out: only for a team run of that one finding, from a mount that can close findings; the wait takes the decision at once and the card hears why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param seen The seen state.
 * @param reason Triage's reason.
 * @param close The close triage proposed, if any.
 * @returns The state the run waits with, or undefined when no close can be offered.
 */
export async function closeOffered(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reason: string,
  close: z.infer<typeof ProposedClose> | undefined,
): Promise<z.infer<typeof Asking> | undefined> {
  const { trust, item, riders } = seen.input;
  if (close === undefined || trust !== 'team' || riders.length > 0) return undefined;
  if (!(await ports.closable(context))) return undefined;
  await raise(ports, context, item, {
    waitStep: 'ask',
    ...closeQuestion(reason, close.note),
    options: optionsOf(AskOption.options),
    count: 1,
    decision: {
      optionId: 'close',
      because: `I checked the code: ${close.note}`,
    },
  });
  return { ...seen, question: reason, close };
}

/**
 * Owes closing the finding in its scanner as decided, with a person's own words as the note when a person answered with some, and ends the run as decided.
 * @param ports The ports.
 * @param context The step's context, whose transaction the close joins.
 * @param seen The seen state.
 * @param close The close the person was asked about.
 * @param words The person's own words, if any.
 * @returns The jump that ends the run, or undefined when the finding's mount can no longer close findings.
 */
export async function closed(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  close: z.infer<typeof ProposedClose>,
  words: string | undefined,
): Promise<Jump<'ended', z.infer<typeof Halt>> | undefined> {
  const note = words === undefined ? close.note : cutAtWord(words, longestNote);
  if (!(await ports.close(context, { note, reason: close.reason }))) return undefined;
  const found = problem(errors, 'error_flow_decided', { reason: note });
  return halted(ports, context, seen, silencedText(note), found);
}
