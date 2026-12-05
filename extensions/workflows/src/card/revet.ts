import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { carried, type Reply, reread } from '../shared/reply';
import { Drafted, type Vetting } from '../shared/state';
import { VetReply } from './vetting';

type DraftedState = z.infer<typeof Drafted>;

/**
 * Sends a change the verifier held to its second look once the repository's CI passed on the head, or, for a push a revision or a review handed over to a repository with no CI, once Edgar's own checks passed on it, so a hold carried by a hand-over has a way out there too; at most once per head; a hold for what review left open is never judged again, since only a later revision's review can clear it; any other change, a head nothing passed or a head already judged again goes straight on to ready, with no session.
 * @param state The drafted state after CI decided.
 * @returns The state for the verifier, or the jump to ready.
 */
export function revetDue(
  state: DraftedState,
): Result<DraftedState | Jump<'ready', DraftedState>, CallFailure> {
  const { ready, stopped } = state.ci;
  const passed =
    ready?.basis === 'forge'
      ? ready.checks !== undefined
      : ready?.basis === 'edgar_verify' && state.handed !== undefined;
  const open = state.vetting.leftOpen ?? [];
  const due =
    state.vetting.verdict === 'hold' &&
    open.length === 0 &&
    stopped === null &&
    passed &&
    state.revetted !== state.head;
  return ok(due ? state : new Jump('ready', state));
}

/**
 * Reads the verifier's second look: its verdict, risk, reason, question and list replace the first, so the body and ready read them, and the account of what changed stays unless it gave a new one. A reply that does not match goes back to it once; a second keeps the first hold, and the run goes on.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The verifier's reply.
 * @returns The state for ready, the jump back to the verifier, or the failure.
 */
export async function revetted(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<Result<DraftedState | Jump<'revet', DraftedState>, CallFailure>> {
  const stored = await carried(ports, context, 'revet', Drafted);
  if (!stored.ok) return stored;
  const { reask: _reask, ...state } = stored.value;
  const judged = { ...state, revetted: state.head };
  const read = reread('revet', reply, VetReply, stored.value);
  if (!read.ok) return ok(judged);
  if (read.value instanceof Jump) return ok(read.value);
  const vetting = {
    ...read.value.value,
    changed: read.value.value.changed ?? state.vetting.changed,
  };
  return ok({ ...judged, vetting });
}

/** The verdict a push to a run's pull request carries when no verifier judged it, as from a review or a revision stored before the gates: held, so the run that opened the pull request has the verifier judge it with CI. */
export const unjudged: z.infer<typeof Vetting> = {
  untested: [],
  risk: 'medium',
  riskReason: 'No verifier judged this push before it reached the pull request.',
  verdict: 'hold',
  question: 'Does the push do what was asked, and nothing more?',
  recommendation: 'ship',
};
