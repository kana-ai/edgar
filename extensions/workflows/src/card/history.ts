import { err, ok, problem, type CallFailure, type Result } from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { cutAtWord, scrub } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { stop, type Bounced, type Reviewed, type RoundFacts } from '../shared/state';
import { pullTitle } from './body';
import { judged } from './review';

/** The most characters of one line of a review fix's commit message. */
const lineLimit = 72;

/**
 * The message of the commit that saves a review round's fixes: the pass, then a line for each finding fixed, in the fixer's words, or each finding the round upheld when the fixer fixed them all without lines, scrubbed of what must never reach a pull request; a round no fixer answered lists nothing.
 * @param round The round whose findings the fixes answer.
 * @param pass The pass's number, counted over the run's saved passes.
 * @returns The message.
 */
export function passMessage(round: z.infer<typeof RoundFacts>, pass: number): string {
  const said = (round.fixes ?? []).map((fix) => fix.message);
  const answered = round.changed === undefined ? [] : round.upheld.map((found) => found.summary);
  const lines = said.length > 0 ? said : answered;
  const listed = lines
    .map((line) => cutAtWord(scrub(line), lineLimit))
    .filter((line) => line !== '')
    .map((line) => `- ${line}`);
  const title = `Code review fixes (pass ${pass})`;
  return listed.length === 0 ? title : `${title}\n\n${listed.join('\n')}`;
}

/**
 * Names the commit a round saves: the change itself after a plan's first round, or the first round a run saves, under the implementer's commit message or else the pull request's title, and the next pass of fixes after each later round.
 * @param state The bounced state.
 * @returns The message, and the pass's number for a pass of fixes.
 */
function commitOf(state: z.infer<typeof Bounced>): {
  readonly message: string;
  readonly pass?: number;
} {
  const last = state.rounds.at(-1);
  if (last === undefined || state.slot.saved === undefined)
    return { message: state.work.commitMessage ?? pullTitle(state.plan) };
  const pass = (state.slot.passes ?? 0) + 1;
  return { message: passMessage(last, pass), pass };
}

/**
 * Lists the paths a round saves: each path changed since the last saved commit that the checks recorded, as the push keeps to, or that is back as the base has it; a file written after the checks recorded the change, such as a check's output or a reproduction, stays out.
 * @param ports The ports.
 * @param slot The checkout.
 * @param since The checkout against the last saved commit.
 * @param signal Stops the reads.
 * @returns The paths, or the failure.
 */
async function savedPaths(
  ports: CardPorts,
  slot: z.infer<typeof Bounced>['slot'],
  since: { readonly path: string; readonly base: string },
  signal: AbortSignal,
): Promise<Result<readonly string[], CallFailure>> {
  const now = await ports.tree(since, signal);
  if (!now.ok) return now;
  const whole = since.base === slot.base ? now : await ports.tree(slot, signal);
  if (!whole.ok) return whole;
  const recorded = new Set(whole.value.recorded);
  const changed = new Set(whole.value.changed);
  return ok(now.value.changed.filter((path) => recorded.has(path) || !changed.has(path)));
}

/**
 * Records the round's facts, then saves the round's paths in a local commit on the commit the round before saved, scanned for credentials first, so a credential a later round removes never rides in an earlier commit; under a sandbox that does not protect the checkout's history nothing is saved, so the push sends one scanned commit.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The bounced state.
 * @param signal Stops the reads, the scan and the commit.
 * @returns The state with the round appended, the saved commit and the passes saved, or the failure; a credential stops the run with `error_scan_refused`.
 */
export async function savedRound(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Bounced>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  const recorded = await judged(ports, context, state, signal);
  if (!recorded.ok || !ports.protectsCheckoutHistory) return recorded;
  const { message, pass } = commitOf(state);
  const after = state.slot.saved ?? state.slot.base;
  const since = { path: state.slot.path, base: after };
  const paths = await savedPaths(ports, state.slot, since, signal);
  if (!paths.ok) return paths;
  const scanned = await ports.scan(since, paths.value, signal);
  if (!scanned.ok) return err(stop(problem(errors, 'error_scan_refused', scanned.error)));
  const saved = await ports.save(state.slot, { message, after, paths: paths.value }, signal);
  if (!saved.ok) return saved;
  const passes = pass === undefined || saved.value === after ? {} : { passes: pass };
  const slot = { ...recorded.value.slot, saved: saved.value, ...passes };
  return ok({ ...recorded.value, slot });
}
