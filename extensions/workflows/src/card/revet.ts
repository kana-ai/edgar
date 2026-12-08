import { ok, type CallFailure, type CheckEvidence, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import type { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { carried, type Reply, reread } from '../shared/reply';
import { type CiEvidence, Drafted, type Vetting } from '../shared/state';
import { withOutcomes } from './parts';
import { forgeOf } from './push';
import { onlyEdgarHolds, partHeld, stillHeld, VetReply, vouched } from './vetting';
import { everyRound, recordedRuns, reviewedTree } from '../verdicts/review';

type DraftedState = z.infer<typeof Drafted>;

/**
 * Sends a change the verifier held to its second look once the repository's CI passed on the head, or, for a push a revision or a review handed over to a repository with no CI, once Edgar's own checks passed on it, so a hold carried by a hand-over has a way out there too; at most once per head. A hold for what review left open, for checks only a person can run, or for another part of the change that was declined is judged again too, so a claim CI or the review disproved leaves the pull request, while the hold itself stays, as `revetted` keeps it, but a check a run recorded on the head's tree covers, which the second look may cite; a hold only Edgar's own holds give, as onlyEdgarHolds says, has nothing of the verifier's to judge again, so it goes on with no session, as does any other change, a head nothing passed or a head already judged again goes straight on to ready, with no session.
 * @param state The drafted state after CI decided.
 * @returns The state for the verifier, or the jump to ready.
 */
function revetDue(
  state: DraftedState,
): Result<DraftedState | Jump<'ready', DraftedState>, CallFailure> {
  const { ready, stopped } = state.ci;
  const passed =
    ready?.basis === 'forge'
      ? ready.checks !== undefined
      : ready?.basis === 'edgar_verify' && state.handed !== undefined;
  const due =
    state.vetting.verdict === 'hold' &&
    stopped === null &&
    passed &&
    state.revetted !== state.head &&
    !onlyEdgarHolds(state.vetting);
  return ok(due ? state : new Jump('ready', state));
}

/**
 * The gate of the verifier's second look: an ending a part of the change told the run since it last listened is taken here, once, with how every part stands now, and a part declined holds the change as partHeld says; the second look is then due as `revetDue` says, by the same guards as any other hold, so a change held by its parts goes to ready with no session, where its pull request is marked ready and names what is open before merge.
 * @param ports The ports.
 * @param context The step's context, whose transaction takes the endings.
 * @param state The drafted state after CI decided.
 * @returns The state for the verifier, the jump to ready, or the failure to read the parts.
 */
export async function revetGate(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
): Promise<Result<DraftedState | Jump<'ready', DraftedState>, CallFailure>> {
  const { state: read } = await withOutcomes(ports, context, state);
  return revetDue({ ...read, vetting: partHeld(read.vetting, read) });
}

/**
 * Readies the verifier's second look: puts the run's checkout exactly at the head it judges, over anything the checkout held, and reads once per head what CI reported on that head, each check's report, annotations and the end of its test job's log, so the verifier judges that tree with that evidence. A check defined by files the change edits is marked, since the change could make it print anything. A forge that serves only pass or fail, or a read that fails, leaves no evidence, and the prompt says so.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state the verifier judges.
 * @param signal Stops the calls.
 * @returns The state at the head with what CI reported on it, or the failure to place the checkout.
 */
export async function revetRead(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const { repository } = state.project;
  const path = await ports.place(context, repository, state.head, signal);
  if (!path.ok) return path;
  const placed = { ...state, slot: { ...state.slot, path: path.value } };
  const { evidence } = forge.value;
  if (state.reports?.head === state.head || evidence === undefined) return ok(placed);
  const read = await evidence(repository, state.head, signal);
  if (!read.ok) return ok(placed);
  const tree = await ports.tree(placed.slot, signal);
  const touched = tree.ok ? tree.value.changed : undefined;
  const checks = bounded(read.value.map((check) => marked(check, touched)));
  return ok({ ...placed, reports: { head: state.head, checks } });
}

/** A check as the state keeps it, before it is cut to the sizes kept. */
type Report = CheckEvidence & { readonly edited?: true };

/**
 * Marks a check whose defining files the change edits, or every check defined in the repository when the change's paths could not be read.
 * @param check What the forge reported.
 * @param touched The paths the change edits, or undefined when they could not be read.
 * @returns The check, marked when what it printed proves nothing.
 */
function marked(check: CheckEvidence, touched: readonly string[] | undefined): Report {
  const { definedBy } = check;
  if (definedBy.length === 0) return check;
  const edits = (path: string) => definedBy.some((prefix) => path.startsWith(prefix));
  return touched === undefined || touched.some(edits) ? { ...check, edited: true } : check;
}

/** The most checks, annotations per check and characters of an annotation, a report and a log the state keeps of what CI reported, and the most characters of all of it, which is what the verifier's prompt carries. */
const evidenceLimits = {
  checks: 40,
  annotations: 20,
  annotation: 1200,
  report: 2000,
  log: 6000,
  total: 40_000,
};

/**
 * Orders what a forge reported as the verifier needs it: checks that ran tests and kept the end of their log first, then failing checks, then the rest, each group in the forge's order.
 * @param checks What the forge reported.
 * @returns The checks in that order.
 */
function ordered(checks: readonly Report[]): readonly Report[] {
  const rank = (check: Report) => (check.log !== null ? 0 : check.verdict === 'failed' ? 1 : 2);
  return [...checks].sort((left, right) => rank(left) - rank(right));
}

/**
 * Cuts what a forge reported to the sizes the state keeps, most needed first: the end of each log is kept, and once the total is spent a check keeps only what fits, its log cut first.
 * @param checks What the forge reported.
 * @returns The checks as the state keeps them.
 */
function bounded(checks: readonly Report[]): z.infer<typeof CiEvidence>['checks'] {
  const limit = evidenceLimits;
  const kept: z.infer<typeof CiEvidence>['checks'] = [];
  let room = limit.total;
  for (const check of ordered(checks).slice(0, limit.checks)) {
    const cut = {
      name: check.name.slice(0, 500),
      verdict: check.verdict,
      report: check.report.slice(0, limit.report),
      annotations: check.annotations
        .slice(0, limit.annotations)
        .map((line) => line.slice(0, limit.annotation)),
      ...(check.edited === true ? { edited: true as const } : {}),
    };
    const fixed = cut.name.length + cut.report.length + cut.annotations.join('').length;
    if (fixed > room) break;
    const space = Math.min(limit.log, room - fixed);
    const log = check.log === null || space === 0 ? '' : check.log.slice(-space);
    kept.push({ ...cut, log: check.log === null || log === '' ? null : log });
    room -= fixed + log.length;
  }
  return kept;
}

/**
 * Reads the verifier's second look: its verdict, risk, reason, question and list replace the first, so the body and ready read them, except that what review left open and the checks only a person can run still hold the change, as stillHeld says, and a change another part of whose change was declined stays held, as partHeld says, and the account of what changed stays unless it gave a new one; what CI reported, which only this look reads, is not carried further. A reply that does not match goes back to it once; a second keeps the first hold, and the run goes on.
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
  const { reask: _reask, reports: _reports, ...state } = stored.value;
  const judged = { ...state, revetted: state.head };
  const read = reread('revet', reply, VetReply, stored.value);
  if (!read.ok) return ok(judged);
  if (read.value instanceof Jump) return ok(read.value);
  const runs = recordedRuns(state, reviewedTree(state));
  const vetting = vouched(
    { ...read.value.value, changed: read.value.value.changed ?? state.vetting.changed },
    runs,
  );
  const rounds = { ...state, rounds: everyRound(state) };
  return ok({ ...judged, vetting: partHeld(stillHeld(vetting, state.vetting, rounds), judged) });
}

/** The verdict a push to a run's pull request carries when no verifier judged it, as from a review or a revision stored before the gates: held, so the run that opened the pull request has the verifier judge it with CI. */
export const unjudged: z.infer<typeof Vetting> = {
  untested: [],
  risk: 'medium',
  riskReason: 'No verifier judged this push before it reached the pull request.',
  verdict: 'hold',
  question: 'A reviewer checks that the push does what was asked, and nothing more.',
  recommendation: 'ship',
  unjudged: true,
};
