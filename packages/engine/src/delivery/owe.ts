import type { RunId } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { redactor } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';

/** Redacts every key shape, such as a GitHub token or a Slack token, from what Edgar writes outward. */
const keyShapesOnly = redactor([]);

/**
 * Copies what Edgar is about to write outward with every key shape redacted, so neither the outside system nor the database keeps one.
 * shortcut: key shapes only, not the worker's own credential values, which the lanes do not hold; pass those values once delivery knows them.
 * @param value The text or JSON to write.
 * @returns The redacted copy.
 */
export function outward(value: JsonValue): JsonValue {
  return z.json().parse(keyShapesOnly(value));
}

/** The state one slot of an outside object should converge to, and for a reply, the upstream comment it answers. */
export interface OwedInput {
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: JsonValue;
  readonly runId: RunId | null;
  readonly parentId?: string;
}

/**
 * Owes a slot its latest desired state, and for a reply the comment it answers, in the caller's transaction; owing again bumps the version, so an older send never wins, and a slot owed again after it settled or failed gets a new id, which queues it behind its target's earlier writes.
 * @param open The caller's transaction.
 * @param write The slot and its desired state.
 * @returns Once the write is owed.
 */
export async function owe(open: DatabaseTransaction, write: OwedInput): Promise<void> {
  await open
    .insertInto('owed_writes')
    .values({
      extension: write.extension,
      target: write.target,
      slot: write.slot,
      desired: jsonb(outward(write.desired)),
      run_id: write.runId,
      parent_id: write.parentId ?? null,
    })
    .onConflict((conflict) =>
      conflict.columns(['extension', 'target', 'slot']).doUpdateSet({
        id: sql<string>`CASE WHEN owed_writes.status IN ('settled', 'failed') THEN uuidv7() ELSE owed_writes.id END`,
        desired: (row) => row.ref('excluded.desired'),
        run_id: (row) => row.ref('excluded.run_id'),
        parent_id: (row) => row.ref('excluded.parent_id'),
        version: sql<number>`owed_writes.version + 1`,
        status: sql<
          'owed' | 'sending'
        >`CASE WHEN owed_writes.status = 'sending' THEN 'sending' ELSE 'owed' END`,
        attempts: sql<number>`CASE WHEN owed_writes.status = 'sending' THEN owed_writes.attempts ELSE 0 END`,
        ready_at: sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      }),
    )
    .execute();
}
