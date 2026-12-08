import type { LocalContext, PullWatch } from '@edgar/engine';
import type { z } from 'zod';
import { heldQuestion, pullLink } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import type { Drafted } from '../shared/state';
import { heldRemindSeconds } from './catalog';
import { forgeOf } from './push';
import { optionsOf, raise } from './questions';
import { moved, speaks } from './tracker';

type DraftedState = z.infer<typeof Drafted>;

/**
 * Names what holds a draft that only a person can clear: each check only a person can run, and each finding review left open.
 * @param state The drafted state.
 * @returns The checks and the findings, none when nothing such holds it.
 */
function heldBy(state: DraftedState): {
  readonly checks: readonly string[];
  readonly open: readonly string[];
} {
  const { personChecks = [], leftOpen = [] } = state.vetting;
  return { checks: personChecks, open: leftOpen.map((entry) => entry.what) };
}

/**
 * Tells whether a pull request left a draft owes its one question: the run speaks for the card, CI did not stop it, and the verifier's verdict holds it for checks only a person can run or for what review left open, which a person has not answered on this head, and no push nobody judged holds it, since a person's word cannot ready that one.
 * @param state The drafted state.
 * @param marked What the pull request is now.
 * @returns Whether it owes the question.
 */
export function owesQuestion(state: DraftedState, marked: 'draft' | 'ready'): boolean {
  const checked = state.asks?.head === state.head && state.asks.checked === true;
  const { verdict, unjudged } = state.vetting;
  const { checks, open } = heldBy(state);
  const holds = verdict === 'hold' && unjudged !== true && checks.length + open.length > 0;
  return speaks(state) && state.ci.stopped === null && holds && marked === 'draft' && !checked;
}

/**
 * Asks the one question a held draft owes, or its one reminder, through the card's question path, offering to close the pull request only on a forge that can: recorded, posted on the card and sent as a notice, the reminder in the same thread; the question also hands the card to the person who asked for the run. Each is keyed on the run, the head and whether it reminds, so it lands once per head: a new head after a push, a CI repair or a catch-up asks again, and a hand-over that pushed nothing new owes no second comment or notice.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The drafted state.
 * @param reminder Whether this is the reminder.
 * @returns Nothing.
 */
export async function askHeld(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  reminder: boolean,
): Promise<void> {
  const link = pullLink(state.project.repository, state.pull);
  const forge = forgeOf(ports, state.project.mount);
  const closable = forge.ok && forge.value.close !== undefined;
  const { comment, ...question } = heldQuestion(link, heldBy(state), { reminder, closable });
  await raise(ports, context, state.input.item, {
    waitStep: 'held',
    ...question,
    options: optionsOf(closable ? ['mark_ready', 'close_pull'] : ['mark_ready']),
    comment,
    count: reminder ? `${state.head}:remind` : state.head,
    consented: 'held-draft',
  });
  if (!reminder) await moved(ports, context, state, 'waiting', 'requester');
}

/**
 * The watch a held draft waits with after its question: the merge wait's own, with when its one reminder is due.
 * @param ports The ports, for the time.
 * @param watch The merge wait's watch.
 * @returns The watch.
 */
export function heldWatch(
  ports: Pick<CardPorts, 'now'>,
  watch: z.infer<typeof PullWatch>,
): z.infer<typeof PullWatch> {
  const remindAt = new Date(ports.now().getTime() + heldRemindSeconds * 1000).toISOString();
  return { ...watch, remindAt };
}
