import {
  ok,
  runId,
  type Forge,
  type PullRequest,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import { transaction, type Database, type DatabaseFailure, type JsonValue } from '@edgar/database';
import { z } from 'zod';
import { sendSignal } from '../store/signals';

/** The signal a run waits on until a person merges or closes its pull request, or the pull request conflicts with its base. */
export const pullSignal = 'pull.closed';

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

/** The input of a step that waits on `pull.closed`: which forge mount, repository and pull request to watch. */
export const PullWatch = z.strictObject({
  mount: z.string().min(1).max(63),
  repository: z.custom<RepositoryName>(
    (value) => typeof value === 'string' && repositoryPattern.test(value),
  ),
  number: z.int().min(1),
});

/** What one watch pass did: pull requests read, runs signalled on a merge, a close or a conflict, and reads or sends that failed. */
export interface PullTally {
  readonly checked: number;
  readonly closed: number;
  readonly failed: number;
}

/** The forges by mount id, the release that sends, the stop signal, and how many waiting runs one pass reads. */
export interface WatchOptions {
  readonly forges: ReadonlyMap<string, Forge>;
  readonly release: string;
  readonly signal: AbortSignal;
  readonly limit: number;
}

/**
 * Reads the runs waiting on a signal with the input of their waiting step, least recently changed first.
 * @param database The typed database.
 * @param signal The signal they wait on.
 * @param limit The most runs to read.
 * @returns The runs and step inputs, or the database failure.
 */
export function waitingRuns(database: Database, signal: string, limit: number) {
  return transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('runs')
        .innerJoin('steps', (join) =>
          join
            .onRef('steps.run_id', '=', 'runs.id')
            .on('steps.status', '=', 'waiting')
            .on('steps.kind', '=', 'wait'),
        )
        .select(['runs.id as runId', 'steps.input as input'])
        .where('runs.status', '=', 'waiting')
        .where('runs.wait_signal', '=', signal)
        .orderBy('runs.updated_at')
        .limit(limit)
        .execute(),
    ),
  );
}

/**
 * What the forge's word on a watched pull request tells its run: merged or closed ends the wait; an open one that conflicts with its base wakes it to catch up, once per head; an open one that merges, or whose mergeable state is unknown, as while the forge works it out, waits for the next pass.
 * @param pull The pull request as the forge reports it.
 * @returns The signal's dedupe key and payload, or undefined while the run keeps waiting.
 */
export function wordOf(
  pull: PullRequest,
): { readonly dedupeKey: string; readonly payload: JsonValue } | undefined {
  const { number, state, url } = pull;
  if (state === 'open')
    return pull.mergeable === 'conflicting'
      ? {
          dedupeKey: `${number}:conflicting:${pull.headSha}`,
          payload: { number, state: 'conflicting', url, head: pull.headSha },
        }
      : undefined;
  return {
    dedupeKey: `${number}:${state}`,
    payload: {
      number,
      state,
      url,
      ...(pull.mergeCommit === undefined ? {} : { mergeCommit: pull.mergeCommit }),
    },
  };
}

/**
 * Reads one watched pull request and signals its run once the forge says it was merged, closed or conflicts with its base.
 * @param database The typed database.
 * @param row The waiting run and its step input.
 * @param options The forges, release and stop signal.
 * @returns 'open' while it keeps waiting, 'closed' once signalled, 'failed' when the input, the read or the send failed.
 */
async function watchOne(
  database: Database,
  row: { readonly runId: string; readonly input: unknown },
  options: WatchOptions,
): Promise<'open' | 'closed' | 'failed'> {
  const watch = PullWatch.safeParse(row.input);
  const forge = watch.success ? options.forges.get(watch.data.mount) : undefined;
  if (!watch.success || forge === undefined) return 'failed';
  const pull = await forge.pull(watch.data.repository, watch.data.number, options.signal);
  if (!pull.ok) return 'failed';
  const word = wordOf(pull.value);
  if (word === undefined) return 'open';
  const sent = await transaction(database, (open) =>
    sendSignal(open, {
      runId: runId.parse(row.runId),
      name: pullSignal,
      ...word,
      sender: { kind: 'engine', id: 'pulls' },
      release: options.release,
    }),
  );
  return sent.ok ? 'closed' : 'failed';
}

/**
 * One watch pass: each run waiting on `pull.closed` gets the forge's word on its pull request; merged, closed or a conflict sends the signal once, so the run goes on and decides.
 * @param database The typed database.
 * @param options The forges, release, stop signal and pass size.
 * @returns The tally, or the database failure of the read.
 */
export async function watchPulls(
  database: Database,
  options: WatchOptions,
): Promise<Result<PullTally, DatabaseFailure>> {
  const rows = await waitingRuns(database, pullSignal, options.limit);
  if (!rows.ok) return rows;
  const tally = { checked: 0, closed: 0, failed: 0 };
  for (const row of rows.value) {
    if (options.signal.aborted) break;
    const outcome = await watchOne(database, row, options);
    tally.checked += 1;
    if (outcome === 'closed') tally.closed += 1;
    if (outcome === 'failed') tally.failed += 1;
  }
  return ok(tally);
}
