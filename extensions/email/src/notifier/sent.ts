import {
  err,
  ok,
  problem,
  type ExtensionState,
  type Problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** The state key that holds the operation ids a mount sent. */
const key = 'sent';

/** The most operation ids kept; the oldest is forgotten first. */
const maximumSent = 200;

const Sent = z.array(z.string().max(200)).max(maximumSent);

/**
 * Reads the operation ids a mount sent; a value of the wrong shape reads as none, since a later write replaces it.
 * @param state The mount's state.
 * @returns The ids and the version a write must name.
 */
async function readSent(
  state: ExtensionState,
): Promise<Result<{ readonly ids: readonly string[]; readonly version: number | null }, Problem>> {
  const entry = await state.read(key);
  if (!entry.ok) return entry;
  if (entry.value === null) return ok({ ids: [], version: null });
  const parsed = Sent.safeParse(entry.value.value);
  return ok({ ids: parsed.success ? parsed.data : [], version: entry.value.version });
}

/**
 * Tells whether a mount already sent the mail of an operation.
 * @param state The mount's state.
 * @param operationId The operation id.
 * @returns True when it is remembered, or `error_email_state_unreadable` with the state's problem as its cause.
 */
export async function wasSent(
  state: ExtensionState,
  operationId: string,
): Promise<Result<boolean, ProviderError>> {
  const current = await readSent(state);
  if (current.ok) return ok(current.value.ids.includes(operationId));
  return err({
    ...problem(errors, 'error_email_state_unreadable'),
    retry: current.error.kind === 'unavailable' ? 'temporary' : 'permanent',
    progress: 'not_sent',
    provider: 'edgar',
    operation: 'state.read',
    vendorCode: current.error.code,
    target: undefined,
    cause: current.error,
  });
}

/**
 * Remembers that a mount sent the mail of an operation, keeping the last 200; when another writer got there first it reads again and tries once more.
 * @param state The mount's state.
 * @param operationId The operation id.
 * @returns Nothing, or the state's problem.
 */
export async function rememberSent(
  state: ExtensionState,
  operationId: string,
): Promise<Result<void, Problem>> {
  let failure: Problem | undefined;
  for (let tries = 0; tries < 2; tries += 1) {
    const current = await readSent(state);
    if (!current.ok) return current;
    if (current.value.ids.includes(operationId)) return ok(undefined);
    const next = [...current.value.ids, operationId].slice(-maximumSent);
    const written = await state.write(key, next, current.value.version);
    if (written.ok) return ok(undefined);
    failure = written.error;
  }
  return failure === undefined ? ok(undefined) : err(failure);
}
