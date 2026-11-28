import { z } from 'zod';
import { Refusal, type RefusalCode } from './refusal';

/** Every answer body: the value, or why the request was refused. */
export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Refusal };

/**
 * Builds the schema of an answer body around the schema of its value.
 * @param value The schema of the accepted value.
 * @returns The schema of `Outcome` for that value.
 */
export function outcomeOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({ ok: z.literal(false), error: Refusal }),
  ]);
}

/**
 * Wraps a value as an accepted answer.
 * @param value The value.
 * @returns The accepted outcome.
 */
export function accepted<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

/**
 * Builds a refused answer.
 * @param code The refusal code.
 * @param message The fixed message, safe to show.
 * @param fix The one thing to do, when there is one.
 * @returns The refused outcome.
 */
export function refused(code: RefusalCode, message: string, fix?: string): Outcome<never> {
  return { ok: false, error: fix === undefined ? { code, message } : { code, message, fix } };
}

/**
 * Turns an answer into what a confirmation dialog shows.
 * @param outcome The answer.
 * @returns `{ok: true}`, or `{ok: false, message}` with the refusal's message.
 */
export function toConfirmation(
  outcome: Outcome<unknown>,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  return outcome.ok ? { ok: true } : { ok: false, message: outcome.error.message };
}
