import { err, fromThrowing, ok, type Result } from '@edgar/core';
import { z } from 'zod';

/** The schema one allowed call's body must match. */
export type BodySchema = z.ZodType<{ readonly model: string }>;

/** A body that matched its call's schema: the model it names and the text to forward. */
export interface CheckedBody {
  readonly model: string;
  readonly body: string;
}

/**
 * Parses a request body and matches it against its call's schema; the forwarded text is serialized again from the parsed value, so a duplicate key cannot read one way here and another way upstream.
 * @param schema The call's schema.
 * @param text The body the client sent.
 * @returns The model and the text to forward, or why the body is refused.
 */
export function checkBody(schema: BodySchema, text: string): Result<CheckedBody, string> {
  const parsed = fromThrowing(
    (): unknown => JSON.parse(text),
    () => 'the body is not JSON',
  );
  if (!parsed.ok) return parsed;
  const checked = schema.safeParse(parsed.value);
  if (checked.success) return ok({ model: checked.data.model, body: JSON.stringify(parsed.value) });
  const issue = checked.error.issues[0];
  const at = issue === undefined ? '' : issue.path.map(String).join('.');
  return err(`${at === '' ? 'the body' : at}: ${issue?.message ?? 'not allowed'}`);
}
