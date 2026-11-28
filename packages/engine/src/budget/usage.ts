import { err, microUsd, ok, problem, type MicroUsd, type Problem, type Result } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { costOf, type Usage } from '@edgar/runtime';
import { sql } from 'kysely';
import { errors } from '../error';
import { tokenHash, type Fence } from '../store/leases';

/** One upstream model request of a session, as the proxy metered it. */
export interface UsageLine {
  readonly sessionId: string;
  readonly requestKey: string;
  readonly usage: Usage;
}

/**
 * Locks the run row for its holder and reads its spend and project; another writer's fence matches nothing.
 * @param open The caller's transaction.
 * @param fence The holder's fence.
 * @returns The run's spend and project, or undefined when the fence no longer holds.
 */
function fencedRun(open: DatabaseTransaction, fence: Fence) {
  return open
    .selectFrom('runs')
    .select(['spent_micro_usd', 'project_id'])
    .where('id', '=', fence.runId)
    .where('epoch', '=', fence.epoch)
    .where((builder) =>
      builder.exists(
        builder
          .selectFrom('leases')
          .select(sql<number>`1`.as('held'))
          .where('leases.kind', '=', 'run')
          .where('leases.subject_id', '=', fence.runId)
          .where('leases.epoch', '=', fence.epoch)
          .where('leases.token_hash', '=', tokenHash(fence.token)),
      ),
    )
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Prices one request with the dated price in force now; a model with no price costs nothing and is kept incomplete.
 * @param open The caller's transaction.
 * @param line The usage line.
 * @returns The price row's id, or null, and the cost, or error_cost_overflow.
 */
async function priced(
  open: DatabaseTransaction,
  line: UsageLine,
): Promise<Result<{ readonly priceId: string | null; readonly cost: MicroUsd }, Problem>> {
  const price = await open
    .selectFrom('prices')
    .selectAll()
    .where('model', '=', line.usage.model)
    .where('effective_at', '<=', sql<Date>`now()`)
    .orderBy('effective_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (price === undefined) return ok({ priceId: null, cost: microUsd.parse(0) });
  const cost = costOf(line.requestKey, line.usage, {
    id: price.id,
    model: price.model,
    effectiveAt: price.effective_at,
    inputMicroUsdPerMtok: price.input_micro_usd_per_mtok,
    cacheReadMicroUsdPerMtok: price.cache_read_micro_usd_per_mtok,
    cacheWriteMicroUsdPerMtok: price.cache_write_micro_usd_per_mtok,
    outputMicroUsdPerMtok: price.output_micro_usd_per_mtok,
  });
  return cost.ok ? ok({ priceId: price.id, cost: cost.value }) : cost;
}

/**
 * Records one request's usage once and adds its cost to the run's spend, under the holder's fence; a replayed request key adds nothing.
 * @param open The caller's transaction; a refusal must roll it back.
 * @param fence The holder's fence, the only writer of the run's spend.
 * @param line The session, the proxy's request key and the tokens.
 * @returns The run's spend after the line, or error_lease_lost, or error_cost_overflow.
 */
export async function recordUsage(
  open: DatabaseTransaction,
  fence: Fence,
  line: UsageLine,
): Promise<Result<{ readonly spent: MicroUsd }, Problem>> {
  const run = await fencedRun(open, fence);
  if (run === undefined)
    return err(problem(errors, 'error_lease_lost', { run: fence.runId, epoch: fence.epoch }));
  const price = await priced(open, line);
  if (!price.ok) return price;
  const usage = line.usage;
  const inserted = await open
    .insertInto('usage')
    .values({
      session_id: line.sessionId,
      request_key: line.requestKey,
      run_id: fence.runId,
      project_id: run.project_id,
      model: usage.model,
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cache_read_tokens: usage.cacheReadTokens,
      cache_write_tokens: usage.cacheWriteTokens,
      price_id: price.value.priceId,
      cost_micro_usd: price.value.cost,
      complete: price.value.priceId !== null && usage.complete,
    })
    .onConflict((conflict) => conflict.columns(['session_id', 'request_key']).doNothing())
    .returning('cost_micro_usd')
    .executeTakeFirst();
  if (inserted === undefined) return ok({ spent: microUsd.parse(run.spent_micro_usd) });
  const updated = await open
    .updateTable('runs')
    .set((builder) => ({
      spent_micro_usd: builder('spent_micro_usd', '+', inserted.cost_micro_usd),
    }))
    .where('id', '=', fence.runId)
    .returning('spent_micro_usd')
    .executeTakeFirstOrThrow();
  return ok({ spent: microUsd.parse(updated.spent_micro_usd) });
}
