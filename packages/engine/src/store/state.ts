import {
  err,
  ok,
  problem,
  type ExtensionState,
  type Problem,
  type Result,
  type StateEntry,
} from '@edgar/core';
import { jsonb, read, transaction, type Database, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';

/** The most bytes a value may take as JSON text; the table allows twice as many, room for the spaces Postgres prints. */
const valueBytes = 1024 * 1024;

/** The longest key, in characters, as the table allows. */
const keyLength = 200;

/**
 * Refuses a write before it reaches the table.
 * @param mountId The mount.
 * @param key The key, cut to the longest a key may be.
 * @param reason Why, in a few words.
 * @returns `error_extension_state_invalid`.
 */
function invalid(mountId: string, key: string, reason: string): Result<never, Problem> {
  return err(
    problem(errors, 'error_extension_state_invalid', {
      mount: mountId,
      key: key.slice(0, keyLength),
      reason,
    }),
  );
}

/**
 * Checks a value and its key before a write.
 * @param mountId The mount.
 * @param key The key.
 * @param value The value.
 * @returns The value as JSON, or `error_extension_state_invalid`.
 */
function checked(mountId: string, key: string, value: unknown): Result<JsonValue, Problem> {
  if (key.length === 0 || key.length > keyLength)
    return invalid(mountId, key, 'the key is not 1 to 200 characters');
  const parsed = z.json().safeParse(value);
  if (!parsed.success) return invalid(mountId, key, 'the value is not JSON');
  if (Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') > valueBytes)
    return invalid(mountId, key, 'the value is larger than 1 MiB');
  return ok(parsed.data);
}

/**
 * Writes one key: a first write when no version is named, or a replace of the version named.
 * @param database The worker's database.
 * @param mountId The mount.
 * @param key The key.
 * @param value The value.
 * @param expectedVersion The version read, or null when the key was absent.
 * @returns The new version, `error_extension_state_conflict` when the key changed since it was read, `error_extension_state_invalid`, or the database failure.
 */
async function write(
  database: Database,
  mountId: string,
  key: string,
  value: unknown,
  expectedVersion: number | null,
): Promise<Result<{ readonly version: number }, Problem>> {
  const json = checked(mountId, key, value);
  if (!json.ok) return json;
  const stored = jsonb(json.value);
  const written = await transaction(database, async (open) =>
    ok(
      expectedVersion === null
        ? await sql<{ version: number }>`
            INSERT INTO extension_state (mount_id, key, value, version)
            VALUES (${mountId}, ${key}, ${stored}, 1)
            ON CONFLICT (mount_id, key) DO NOTHING
            RETURNING version`.execute(open)
        : await sql<{ version: number }>`
            UPDATE extension_state SET value = ${stored}, version = version + 1, updated_at = now()
            WHERE mount_id = ${mountId} AND key = ${key} AND version = ${expectedVersion}
            RETURNING version`.execute(open),
    ),
  );
  if (!written.ok) return written;
  const [row] = written.value.rows;
  if (row === undefined)
    return err(problem(errors, 'error_extension_state_conflict', { mount: mountId, key }));
  return ok({ version: row.version });
}

/**
 * Builds one mount's state on the worker's database; every read and write is keyed by the mount, so it reaches only its own entries.
 * @param database The worker's database.
 * @param mountId The mount.
 * @returns The mount's state.
 */
export function mountState(database: Database, mountId: string): ExtensionState {
  return {
    read: async (key): Promise<Result<StateEntry | null, Problem>> => {
      const found = await read(database, (open) =>
        open
          .selectFrom('extension_state')
          .select(['value', 'version'])
          .where('mount_id', '=', mountId)
          .where('key', '=', key)
          .executeTakeFirst(),
      );
      if (!found.ok) return found;
      return ok(found.value ?? null);
    },
    write: (key, value, expectedVersion) => write(database, mountId, key, value, expectedVersion),
  };
}
