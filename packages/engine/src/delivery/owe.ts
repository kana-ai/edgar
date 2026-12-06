import { cardIdOf, cardRequestOf, type RunId } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { redactor, type Redact } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { replaying } from '../store/replay';

/** Redacts every key shape, such as a GitHub token or a Slack token, from what Edgar writes outward. */
const keyShapesOnly = redactor([]);

/** The shortest held value a delivery redacts; a shorter one, such as `on` or `1`, would shred ordinary text. */
const shortestSecret = 8;

/**
 * Builds the redactor the delivery lanes pass everything through just before it is sent: the held credential values of at least eight characters, then every key shape.
 * @param secrets The credential values the process holds.
 * @returns The redactor.
 */
export function outwardRedactor(secrets: readonly string[]): Redact {
  return redactor(secrets.filter((secret) => secret.length >= shortestSecret));
}

/**
 * Copies what Edgar is about to write outward with every key shape redacted, so neither the outside system nor the database keeps one.
 * shortcut: key shapes only, since the credential values are known to the delivery lanes, which redact them just before sending; a stored row keeps such a value until it is purged, so redact here too once the writers know the values.
 * @param value The text or JSON to write.
 * @returns The redacted copy.
 */
export function outward(value: JsonValue): JsonValue {
  return z.json().parse(keyShapesOnly(value));
}

/** The state one slot of an outside object should converge to, for a reply the upstream comment it answers, and for a card Edgar files the log source and incident it tracks. */
export interface OwedInput {
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: JsonValue;
  readonly runId: RunId | null;
  readonly parentId?: string;
  readonly source?: string;
  readonly fingerprint?: string;
}

/** An incident fingerprint as filed cards keep it: 16 hex characters. */
const incidentPrint = /^[0-9a-f]{16}$/;

/**
 * Names the card a `file` write files by its id on the tracker, from the key its desired value names.
 * shortcut: the id is the one a tracker that picks its cards' ids from their key gives, as Linear does; record the id a filing answers with if a tracker that picks its own ids ever files cards.
 * @param desired The write's desired value, as it is stored.
 * @returns The card's id, or undefined when the value names no card with a key.
 */
export function filedCardOf(desired: JsonValue): string | undefined {
  const card = typeof desired === 'string' ? cardRequestOf(desired, '') : undefined;
  return card === undefined ? undefined : cardIdOf(card.key);
}

/**
 * Records the card a `file` write files, once, with the log source and incident it tracks, so feeds on every mount skip it, windows know its incident and the own-fault reader knows its runs, whatever its text says.
 * @param open The caller's transaction.
 * @param write The write, owed by a real run.
 * @param desired Its desired value, as it is stored.
 * @returns Once recorded, or at once for any other slot.
 */
async function recordFiled(
  open: DatabaseTransaction,
  write: OwedInput,
  desired: JsonValue,
): Promise<void> {
  const card = write.slot === 'file' ? filedCardOf(desired) : undefined;
  if (card === undefined) return;
  const fingerprint = write.fingerprint;
  await open
    .insertInto('filed_cards')
    .values({
      tracker: write.extension,
      card,
      source: write.source ?? null,
      fingerprint:
        fingerprint !== undefined && incidentPrint.test(fingerprint) ? fingerprint : null,
    })
    .onConflict((conflict) => conflict.columns(['tracker', 'card']).doNothing())
    .execute();
}

/**
 * Owes a slot its latest desired state, and for a reply the comment it answers, in the caller's transaction, recording the card a `file` write files; owing again bumps the version, so an older send never wins, and a slot owed again after it settled or failed gets a new id, which queues it behind its target's earlier writes. A replay run owes nothing, so its card never hears of it and the slot keeps what its real runs owe.
 * @param open The caller's transaction.
 * @param write The slot and its desired state.
 * @returns Once the write is owed, or at once for a replay.
 */
export async function owe(open: DatabaseTransaction, write: OwedInput): Promise<void> {
  if (await replaying(open, write.runId)) return;
  const desired = outward(write.desired);
  await recordFiled(open, write, desired);
  await open
    .insertInto('owed_writes')
    .values({
      extension: write.extension,
      target: write.target,
      slot: write.slot,
      desired: jsonb(desired),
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
