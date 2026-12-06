import { problem, type SilenceReason, type UpstreamId } from '@edgar/core';
import type { Jump, LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { closedPartText, closeQuestion, cutAtWord, silencedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { AskOption, type Asking, type Halt, type RunInput, type Seen } from '../shared/state';
import type { CloseReason, ProposedClose } from '../verdicts/triage';
import { optionsOf, raise } from './questions';
import { comment, halted } from './tracker';

/** The longest note a scanner is given. */
const longestNote = 2000;

/** The reason a scanner hears for each reason Edgar closes a finding: a risk to tolerate is the scanner's accepted risk, which only a scanner that tolerates risk takes from Edgar. */
const scannerReasons = {
  inaccurate: 'inaccurate',
  unused: 'unused',
  tolerable: 'accepted',
} as const satisfies Record<CloseReason, SilenceReason>;

/**
 * Tells whether a run may close its findings itself for a reason: it is a team's run, and the item it came from is from a mount that can close findings for that reason. A close's proof is checked before, in the step that reads the reply.
 * @param ports The ports.
 * @param context The step's context.
 * @param input The run input.
 * @param reason Why Edgar closes them.
 * @returns Whether it may.
 */
export async function closable(
  ports: CardPorts,
  context: LocalContext,
  input: RunInput,
  reason: CloseReason,
): Promise<boolean> {
  return input.trust === 'team' && (await ports.closable(context, scannerReasons[reason]));
}

/**
 * Decides to close the finding a card is in its scanner, and each other finding its batch carries, when triage proposed it with a proof that held: only for a team run, from a mount that can close findings; the wait takes the decision at once and the card hears why.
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
  close: ProposedClose | undefined,
): Promise<z.infer<typeof Asking> | undefined> {
  if (close === undefined || !(await closable(ports, context, seen.input, close.reason)))
    return undefined;
  await raise(ports, context, seen.input.item, {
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
 * Owes closing the finding in its scanner, and each other finding its batch carries, as decided, with a person's own words as the note when a person answered with some, and ends the run as decided.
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
  close: ProposedClose,
  words: string | undefined,
): Promise<Jump<'ended', z.infer<typeof Halt>> | undefined> {
  const note = words === undefined ? close.note : cutAtWord(words, longestNote);
  if (!(await ports.close(context, { note, reason: scannerReasons[close.reason] })))
    return undefined;
  const found = problem(errors, 'error_flow_decided', { reason: note });
  return halted(ports, context, seen, silencedText(note, close.proof), found);
}

/**
 * Closes the finding a card is in its scanner at once, and each other finding its batch carries, when the planner's decline proposed it with a proof that held, through the same gate as triage's close: only for a team run, from a mount that can close findings.
 * @param ports The ports.
 * @param context The step's context, whose transaction the close joins.
 * @param seen The run's state.
 * @param close The close the planner proposed, if any.
 * @param proven Whether its proof held.
 * @returns The jump that ends the run, or undefined when no close is taken.
 */
export async function closedAtOnce(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  close: ProposedClose | undefined,
  proven: boolean,
): Promise<Jump<'ended', z.infer<typeof Halt>> | undefined> {
  if (!proven || close === undefined || !(await closable(ports, context, seen.input, close.reason)))
    return undefined;
  return closed(ports, context, seen, close, undefined);
}

/**
 * Closes in their scanner only the findings of a batch whose own places the close's proof quotes, says on the card which ones and on what lines, and leaves the others to be worked.
 * @param ports The ports.
 * @param context The step's context, whose transaction the close and comment join.
 * @param seen The run's state.
 * @param close The close proposed, its proof checked.
 * @param quoted The findings it covers.
 * @returns What the planner is told of the findings closed, or undefined when the mount took no close.
 */
export async function closedInPart(
  ports: CardPorts,
  context: LocalContext,
  seen: { readonly input: RunInput },
  close: ProposedClose,
  quoted: readonly UpstreamId[],
): Promise<string | undefined> {
  const decision = { note: close.note, reason: scannerReasons[close.reason], only: quoted };
  if (!(await closable(ports, context, seen.input, close.reason))) return undefined;
  if (!(await ports.close(context, decision))) return undefined;
  await comment(ports, context, seen, 'closed', closedPartText(close.note, close.proof, quoted));
  return `Edgar closed ${quoted.join(', ')} in the scanner on its proof: ${close.note} Plan the change for the other findings this card carries.`;
}
