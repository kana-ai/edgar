import type { RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';

/** How a cancelled run ended, as far as its question thread is told. */
export interface Cancelled {
  /** True when a feeder cancelled it because its card was closed or taken where it came from, so its question is no longer needed. */
  readonly closed: boolean;
  /** True when the canceller asked that no one be told. */
  readonly quiet: boolean;
}

/** The part of a cancel's journal entry that says whether it was quiet. */
const CancelData = z.object({ quiet: z.literal(true).optional() });

/**
 * Reads who asked for a run's cancel and whether quietly: the newest cancel a member or a feeder made, never the worker that stopped a running run once asked; a run a step declined was cancelled by neither.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Whether a feeder cancelled it, and whether quietly.
 */
export async function cancelledOf(open: DatabaseTransaction, run: RunId): Promise<Cancelled> {
  const declined = await open
    .selectFrom('runs')
    .select('id')
    .where('id', '=', run)
    .where('failure', 'is not', null)
    .executeTakeFirst();
  if (declined !== undefined) return { closed: false, quiet: false };
  const row = await open
    .selectFrom('step_events')
    .select(['actor_kind', 'data'])
    .where('run_id', '=', run)
    .where('type', 'in', ['run_cancel_requested', 'run_cancelled'])
    .where('actor_kind', 'in', ['member', 'feeder'])
    .orderBy('n', 'desc')
    .executeTakeFirst();
  const quiet = CancelData.safeParse(row?.data).data?.quiet === true;
  return { closed: row?.actor_kind === 'feeder', quiet };
}
