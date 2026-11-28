import { err, ok, problem, type Problems, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** A parsed postgres:// URL; the only value a connection accepts. */
export const DatabaseURL = z.url({ protocol: /^postgres(ql)?$/ }).brand<'DatabaseURL'>();
/** A parsed postgres:// URL; the only value a connection accepts. */
export type DatabaseURL = z.infer<typeof DatabaseURL>;

/**
 * Parses a database URL read from an environment variable, never echoing it.
 * @param value The variable's value.
 * @param variable The variable's name, for the message.
 * @returns The branded URL, or why it is not one.
 */
export function parseDatabaseURL(value: string, variable: string): Result<DatabaseURL, Problems> {
  const parsed = DatabaseURL.safeParse(value);
  return parsed.success
    ? ok(parsed.data)
    : err([problem(errors, 'error_database_url_invalid', { variable })]);
}
