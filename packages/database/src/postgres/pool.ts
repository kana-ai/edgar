import { Kysely, PostgresDialect, sql, type RawBuilder, type Transaction } from 'kysely';
import pg from 'pg';
import type { JsonValue, Tables } from '../../tables';
import type { DatabaseURL } from './url';

/** How the one pool of a process connects; `idleFailure` hears an idle connection the server closed, which the pool already replaced. */
export interface DatabaseSettings {
  readonly url: DatabaseURL;
  readonly poolSize: number;
  readonly statementTimeoutMilliseconds: number;
  readonly lockTimeoutMilliseconds: number;
  readonly idleInTransactionTimeoutMilliseconds: number;
  readonly idleFailure?: (failure: Error) => void;
}

/** The session limits every connection starts with unless the settings say otherwise. */
export const defaultSessionLimits = {
  poolSize: 10,
  statementTimeoutMilliseconds: 5_000,
  lockTimeoutMilliseconds: 2_000,
  idleInTransactionTimeoutMilliseconds: 10_000,
} as const;

/** The typed database every query goes through. */
export type Database = Kysely<Tables>;

/** An open transaction on the typed database. */
export type DatabaseTransaction = Transaction<Tables>;

/**
 * Builds the startup options string, so each connection has its limits before its first query.
 * @param settings The pool settings.
 * @returns The libpq `options` value.
 */
export function sessionOptions(settings: DatabaseSettings): string {
  return [
    `-c statement_timeout=${settings.statementTimeoutMilliseconds}`,
    `-c lock_timeout=${settings.lockTimeoutMilliseconds}`,
    `-c idle_in_transaction_session_timeout=${settings.idleInTransactionTimeoutMilliseconds}`,
    '-c TimeZone=UTC',
  ].join(' ');
}

/**
 * Parses an int8 as a number; a value past the safe range breaks the money and counter invariant, so it is a bug.
 * @param text The value as the server sent it.
 * @returns The number.
 */
export function parseSafeInteger(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error(`int8 ${text} is not a safe integer`);
  return value;
}

/**
 * Builds the type parsers of one pool, never touching the driver's global parsers.
 * @returns The parsers.
 */
function databaseTypes(): pg.TypeOverrides {
  const types = new pg.TypeOverrides();
  types.setTypeParser(pg.types.builtins.INT8, parseSafeInteger);
  return types;
}

/**
 * Makes text storable in jsonb, which refuses the NUL character and half of a two-unit character: the NUL is dropped and a half is replaced by U+FFFD.
 * @param text The text, as a tool or a person wrote it.
 * @returns The storable text.
 */
function storableText(text: string): string {
  return text.replaceAll('\u0000', '').toWellFormed();
}

/**
 * Whether text holds a character jsonb refuses.
 * @param text The text.
 * @returns True when it holds a NUL or half of a two-unit character.
 */
function refused(text: string): boolean {
  return text.includes('\u0000') || !text.isWellFormed();
}

/**
 * Cleans each string and object key on its way into the JSON text, so a value carrying text a tool printed is stored instead of failing the whole write.
 * @param _key The key the value sits under, cleaned with its object.
 * @param value The value.
 * @returns The value with storable text.
 */
function storableJson(_key: string, value: unknown): unknown {
  if (typeof value === 'string') return refused(value) ? storableText(value) : value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Object.keys(value).some(refused)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [storableText(key), item]));
}

/**
 * Binds a value as jsonb; the driver would send a JavaScript array as a Postgres array. Every jsonb write goes through here, so text jsonb refuses is cleaned once for all of them.
 * @param value The JSON value.
 * @returns The bound, cast value.
 */
export function jsonb(value: JsonValue): RawBuilder<JsonValue> {
  return sql<JsonValue>`${JSON.stringify(value, storableJson)}::jsonb`;
}

/**
 * Drops the error of an idle connection the server closed: the pool already discarded that client and opens a new one on the next checkout, and a query on a broken connection returns its own failure as a value.
 * @param _failure What the idle client emitted.
 * @returns Nothing.
 */
function dropIdleFailure(_failure: Error): void {}

/**
 * Drops the error event of a checked-out connection: the same failure rejects the query that was running, where it is classified.
 * @param _failure What the client emitted.
 * @returns Nothing.
 */
function surfacedOnTheQuery(_failure: Error): void {}

/**
 * Creates the one pool of a process with its session limits and parsers.
 * @param settings The pool settings.
 * @returns The typed database; destroy it last at shutdown.
 */
export function createDatabase(settings: DatabaseSettings): Database {
  const pool = new pg.Pool({
    connectionString: settings.url,
    max: settings.poolSize,
    options: sessionOptions(settings),
    types: databaseTypes(),
  });
  pool.on('error', settings.idleFailure ?? dropIdleFailure);
  pool.on('connect', (client) => {
    client.on('error', surfacedOnTheQuery);
  });
  return new Kysely<Tables>({ dialect: new PostgresDialect({ pool }) });
}
