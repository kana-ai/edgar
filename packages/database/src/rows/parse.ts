import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import type { JsonValue, Tables } from '../../tables';
import { errors } from '../error';

/** The name of a table the migrations create. */
export type TableName = keyof Tables;

/** A row that does not match its schema; the engine quarantines its run instead of throwing. */
export interface CorruptRow extends Problem {
  readonly table: TableName;
  readonly key: string;
  readonly issues: readonly string[];
}

/** Parses a `jsonb` value; its narrow shape comes from the schema of its column's owner. */
export const jsonValue: z.ZodType<JsonValue, JsonValue> = z.json();

/** Parses a `timestamptz` value. */
export const timestamp = z.date();

/** Parses a `bytea` value. */
export const bytes = z.instanceof(Buffer);

/** Parses an `integer` or `smallint` value. */
export const integer = z.int();

/**
 * Parses a row read from the database; a mismatch is a value, never a throw.
 * @param schema The row's schema.
 * @param table The table it came from.
 * @param key The row's key, for the message.
 * @param row What the query returned.
 * @returns The parsed row, or `error_database_corrupt_row` with every issue.
 */
export function parseRow<S extends z.ZodType>(
  schema: S,
  table: TableName,
  key: string,
  row: unknown,
): Result<z.output<S>, CorruptRow> {
  const parsed = schema.safeParse(row);
  if (parsed.success) return ok(parsed.data);
  const issues = parsed.error.issues.map(
    (issue) => `${issue.path.join('.') || '(row)'}: ${issue.message}`,
  );
  return err({
    ...problem(errors, 'error_database_corrupt_row', { table, key }),
    table,
    key,
    issues,
  });
}
