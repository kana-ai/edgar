import type { RunId } from '@edgar/core';
import type { DatabaseTransaction, JsonValue } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';

/**
 * Marks a run's frozen settings as a replay of another run, so the replay writes nothing outward and stays out of its card's family; a retry and a part keep the mark, since they copy the settings, and a replay of a replay keeps the first run it replays, so every replay names the real run.
 * @param settings The settings of the run replayed.
 * @param of The run replayed.
 * @returns The settings with the mark, or only the mark when the settings are no object.
 */
export function replaySettings(settings: JsonValue, of: RunId): JsonValue {
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings))
    return { replay: of };
  const root = settings['replay'];
  return { ...settings, replay: typeof root === 'string' ? root : of };
}

/**
 * Matches the runs that are no replay, by the mark of their frozen settings.
 * @param table The runs table or its alias in the query, such as runs or r.
 * @returns The condition.
 */
export function notReplay(table: string): RawBuilder<boolean> {
  return sql<boolean>`(${sql.ref(`${table}.settings`)}->>'replay') IS NULL`;
}

/**
 * Tells whether a run is a replay, which writes nothing outward: no card write, no message and no question to a person.
 * @param transaction The caller's transaction.
 * @param run The run, or null for a write of no run.
 * @returns True for a replay.
 */
export async function replaying(
  transaction: DatabaseTransaction,
  run: RunId | null,
): Promise<boolean> {
  if (run === null) return false;
  const found = await transaction
    .selectFrom('runs')
    .select(sql<string | null>`settings->>'replay'`.as('replay'))
    .where('id', '=', run)
    .executeTakeFirst();
  return typeof found?.replay === 'string';
}
