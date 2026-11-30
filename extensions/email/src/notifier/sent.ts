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
const sentKey = 'sent';

/** The state key that holds when a mount last sent a budget notice, in milliseconds since the epoch. */
const budgetKey = 'budget';

/** The most operation ids kept; the oldest is forgotten first. */
const maximumSent = 200;

/** How long after a budget notice another one is held back, in milliseconds. */
const budgetQuiet = 3_600_000;

const Sent = z.array(z.string().max(200)).max(maximumSent);

const Stamp = z.int().min(0).nullable();

/** A value read from a mount's state, and the version a write must name. */
interface Versioned<T> {
  readonly value: T;
  readonly version: number | null;
}

/**
 * Reads one key of a mount's state; a value of the wrong shape reads as empty, since a later write replaces it.
 * @param state The mount's state.
 * @param key The key.
 * @param schema The shape of its value.
 * @param empty What an absent or misshapen value reads as.
 * @returns The value and the version a write must name.
 */
async function readKey<T>(
  state: ExtensionState,
  key: string,
  schema: z.ZodType<T>,
  empty: T,
): Promise<Result<Versioned<T>, Problem>> {
  const entry = await state.read(key);
  if (!entry.ok) return entry;
  if (entry.value === null) return ok({ value: empty, version: null });
  const parsed = schema.safeParse(entry.value.value);
  return ok({ value: parsed.success ? parsed.data : empty, version: entry.value.version });
}

/**
 * Changes one key of a mount's state by compare-and-swap; when another writer got there first it reads again and tries once more.
 * @param state The mount's state.
 * @param key The key.
 * @param read Reads the key's current value.
 * @param next The value to write from the current one, or undefined when nothing needs writing.
 * @returns Nothing, or the state's problem.
 */
async function changeKey<T>(
  state: ExtensionState,
  key: string,
  read: () => Promise<Result<Versioned<T>, Problem>>,
  next: (current: T) => T | undefined,
): Promise<Result<void, Problem>> {
  let failure: Problem | undefined;
  for (let tries = 0; tries < 2; tries += 1) {
    const current = await read();
    if (!current.ok) return current;
    const value = next(current.value.value);
    if (value === undefined) return ok(undefined);
    const written = await state.write(key, value, current.value.version);
    if (written.ok) return ok(undefined);
    failure = written.error;
  }
  return failure === undefined ? ok(undefined) : err(failure);
}

/**
 * Turns a mail that may have gone, but whose operation id could not be kept, into a failure no retry repeats: a retry would find no record and send the mail a second time.
 * @param sent SendGrid's failure, which did not say whether it sent the mail.
 * @param failure The state's problem.
 * @returns `error_email_send_unrecorded`, permanent, with the state's problem as its cause.
 */
export function unrecorded(sent: ProviderError, failure: Problem): ProviderError {
  return {
    ...problem(errors, 'error_email_send_unrecorded'),
    retry: 'permanent',
    progress: sent.progress,
    provider: 'edgar',
    operation: 'state.write',
    vendorCode: failure.code,
    target: sent.target,
    cause: failure,
  };
}

/**
 * Turns a state read that failed into the notifier's failure: temporary while the state is unavailable.
 * @param failure The state's problem.
 * @returns `error_email_state_unreadable` with the state's problem as its cause.
 */
function unreadable(failure: Problem): ProviderError {
  return {
    ...problem(errors, 'error_email_state_unreadable'),
    retry: failure.kind === 'unavailable' ? 'temporary' : 'permanent',
    progress: 'not_sent',
    provider: 'edgar',
    operation: 'state.read',
    vendorCode: failure.code,
    target: undefined,
    cause: failure,
  };
}

/**
 * Reads the operation ids a mount sent.
 * @param state The mount's state.
 * @returns The ids and the version a write must name.
 */
async function readSent(
  state: ExtensionState,
): Promise<Result<Versioned<readonly string[]>, Problem>> {
  return readKey<readonly string[]>(state, sentKey, Sent, []);
}

/**
 * Reads when a mount last sent a budget notice.
 * @param state The mount's state.
 * @returns The time, null when never, and the version a write must name.
 */
async function readBudget(
  state: ExtensionState,
): Promise<Result<Versioned<number | null>, Problem>> {
  return readKey(state, budgetKey, Stamp, null);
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
  return current.ok
    ? ok(current.value.value.includes(operationId))
    : err(unreadable(current.error));
}

/**
 * Remembers that a mount sent the mail of an operation, keeping the last 200.
 * @param state The mount's state.
 * @param operationId The operation id.
 * @returns Nothing, or the state's problem.
 */
export async function rememberSent(
  state: ExtensionState,
  operationId: string,
): Promise<Result<void, Problem>> {
  return changeKey(
    state,
    sentKey,
    () => readSent(state),
    (ids) => (ids.includes(operationId) ? undefined : [...ids, operationId].slice(-maximumSent)),
  );
}

/**
 * Tells whether a mount sent a budget notice less than an hour ago, so another one is held back.
 * @param state The mount's state.
 * @param now The time now, in milliseconds since the epoch.
 * @returns True inside the hour, or `error_email_state_unreadable` with the state's problem as its cause.
 */
export async function budgetQuietNow(
  state: ExtensionState,
  now: number,
): Promise<Result<boolean, ProviderError>> {
  const current = await readBudget(state);
  if (!current.ok) return err(unreadable(current.error));
  const last = current.value.value;
  return ok(last !== null && now - last < budgetQuiet);
}

/**
 * Remembers when a mount's budget notice was accepted, keeping the later time when another writer got there first.
 * @param state The mount's state.
 * @param at When SendGrid accepted it, in milliseconds since the epoch.
 * @returns Nothing, or the state's problem.
 */
export async function rememberBudget(
  state: ExtensionState,
  at: number,
): Promise<Result<void, Problem>> {
  return changeKey(
    state,
    budgetKey,
    () => readBudget(state),
    (last) => (last !== null && last >= at ? undefined : at),
  );
}
