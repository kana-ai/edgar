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
 * The message of the commit that saves a review round's fixes: the pass, then a line for each finding fixed, in the fixer's words, or each finding the round upheld when the fixer gave none, scrubbed of what must never reach a pull request.
 * @param round The round whose findings the fixes answer.
 * @returns The message.
 */
export function passMessage(round: z.infer<typeof RoundFacts>): string {
  const said = (round.fixes ?? []).map((fix) => fix.message);
  const lines = said.length > 0 ? said : round.upheld.map((finding) => finding.summary);
  const listed = lines
    .map((line) => cutAtWord(scrub(line), lineLimit))
    .filter((line) => line !== '')
    .map((line) => `- ${line}`);
  const title = `Code review fixes (pass ${round.round})`;
  return listed.length === 0 ? title : `${title}\n\n${listed.join('\n')}`;
}

/**
 * Records the round's facts, then saves the change in a local commit on the commit the round before saved: the change itself after a plan's first round, or the first round a run saves, under the implementer's commit message or else the pull request's title, and the fixes after each later round; what the round changed since that commit is scanned for credentials first, so a credential a later round removes never rides in an earlier commit.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The bounced state.
 * @param signal Stops the reads, the scan and the commit.
 * @returns The state with the round appended and the saved commit, or the failure; a credential stops the run with `error_scan_refused`.
 */
export async function savedRound(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Bounced>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  const recorded = await judged(ports, context, state, signal);
  if (!recorded.ok) return recorded;
  const last = state.rounds.at(-1);
  const { saved: before } = state.slot;
  const message =
    last === undefined || before === undefined
      ? (state.work.commitMessage ?? pullTitle(state.plan))
      : passMessage(last);
  const after = before ?? state.slot.base;
  const since = { path: state.slot.path, base: after };
  const tree = await ports.tree(since, signal);
  if (!tree.ok) return tree;
  const scanned = await ports.scan(since, tree.value.changed, signal);
  if (!scanned.ok) return err(stop(problem(errors, 'error_scan_refused', scanned.error)));
  const saved = await ports.save(state.slot, { message, after }, signal);
  if (!saved.ok) return saved;
  return ok({ ...recorded.value, slot: { ...recorded.value.slot, saved: saved.value } });
}
