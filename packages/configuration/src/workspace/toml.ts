import {
  describeThrown,
  err,
  fromThrowing,
  ok,
  problem,
  type Problems,
  type Result,
} from '@edgar/core';
import type { z } from 'zod';
import { errors } from '../error';
import { issuesToProblems } from '../schema/issues';

/**
 * Parses a TOML file and checks it against a strict schema.
 * @param file The file's path, for messages.
 * @param text The file's text.
 * @param schema The schema the file must match.
 * @returns The parsed value, or every problem found.
 */
export function parseTomlFile<Schema extends z.ZodType>(
  file: string,
  text: string,
  schema: Schema,
): Result<z.output<Schema>, Problems> {
  const raw = fromThrowing(
    (): unknown => Bun.TOML.parse(text),
    (thrown) => [
      problem(errors, 'error_toml_unreadable', { file, reason: describeThrown(thrown) }),
    ],
  );
  if (!raw.ok) return raw;
  const parsed = schema.safeParse(raw.value);
  return parsed.success ? ok(parsed.data) : err(issuesToProblems(file, parsed.error));
}
