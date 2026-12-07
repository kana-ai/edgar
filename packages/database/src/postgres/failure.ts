import { problem, type Problem } from '@edgar/core';
import pg from 'pg';
import { errors } from '../error';

/** Whether retrying this one operation can help. */
export type Retry = 'permanent' | 'temporary' | 'exhausted';

/** How far the request got before it failed. */
export type Progress = 'not_sent' | 'sent_without_answer' | 'bad_answer' | 'refused';

/** Where the failure came from. */
export type Stage = 'connect' | 'statement' | 'commit';

type FailureCode =
  | 'error_database_unavailable'
  | 'error_database_authentication_failed'
  | 'error_database_not_found'
  | 'error_database_unique_violation'
  | 'error_database_foreign_key_violation'
  | 'error_database_exclusion_violation'
  | 'error_database_check_violation'
  | 'error_database_not_null_violation'
  | 'error_database_serialization_failure'
  | 'error_database_deadlock'
  | 'error_database_statement_timeout'
  | 'error_database_lock_timeout'
  | 'error_database_append_only'
  | 'error_database_cancelled'
  | 'error_database_schema_mismatch'
  | 'error_database_permission_denied'
  | 'error_database_invalid_value'
  | 'error_database_unexpected';

interface Mapping {
  readonly code: FailureCode;
  readonly retry: Retry;
  readonly progress: Progress;
}

/** A classified database failure: the problem a person reads, plus the facts code branches on. */
export interface DatabaseFailure extends Problem {
  readonly code: FailureCode;
  readonly retry: Retry;
  readonly progress: Progress;
  readonly vendorCode: string | undefined;
  readonly constraint: string | undefined;
  readonly cause: unknown;
}

type SQLState =
  | '23505'
  | '23503'
  | '23001'
  | '23P01'
  | '23514'
  | '23502'
  | '40001'
  | '40P01'
  | '57014'
  | '55P03'
  | '0A000'
  | '57P01'
  | '57P02'
  | '57P03'
  | '53300'
  | '28P01'
  | '28000'
  | '3D000'
  | '25P03'
  | '42P01'
  | '42703'
  | '42501'
  | '53100'
  | '22P02'
  | '22P05'
  | '22021';

const sqlStates = {
  '23505': { code: 'error_database_unique_violation', retry: 'permanent', progress: 'refused' },
  '23503': {
    code: 'error_database_foreign_key_violation',
    retry: 'permanent',
    progress: 'refused',
  },
  '23001': {
    code: 'error_database_foreign_key_violation',
    retry: 'permanent',
    progress: 'refused',
  },
  '23P01': { code: 'error_database_exclusion_violation', retry: 'permanent', progress: 'refused' },
  '23514': { code: 'error_database_check_violation', retry: 'permanent', progress: 'refused' },
  '23502': { code: 'error_database_not_null_violation', retry: 'permanent', progress: 'refused' },
  '40001': {
    code: 'error_database_serialization_failure',
    retry: 'temporary',
    progress: 'refused',
  },
  '40P01': { code: 'error_database_deadlock', retry: 'temporary', progress: 'refused' },
  '57014': { code: 'error_database_statement_timeout', retry: 'permanent', progress: 'refused' },
  '55P03': { code: 'error_database_lock_timeout', retry: 'permanent', progress: 'refused' },
  '0A000': { code: 'error_database_append_only', retry: 'permanent', progress: 'refused' },
  '57P01': {
    code: 'error_database_unavailable',
    retry: 'permanent',
    progress: 'sent_without_answer',
  },
  '57P02': {
    code: 'error_database_unavailable',
    retry: 'permanent',
    progress: 'sent_without_answer',
  },
  '57P03': { code: 'error_database_unavailable', retry: 'permanent', progress: 'not_sent' },
  '53300': { code: 'error_database_unavailable', retry: 'permanent', progress: 'not_sent' },
  '28P01': {
    code: 'error_database_authentication_failed',
    retry: 'permanent',
    progress: 'refused',
  },
  '28000': {
    code: 'error_database_authentication_failed',
    retry: 'permanent',
    progress: 'refused',
  },
  '3D000': { code: 'error_database_not_found', retry: 'permanent', progress: 'refused' },
  '25P03': {
    code: 'error_database_unavailable',
    retry: 'permanent',
    progress: 'sent_without_answer',
  },
  '42P01': { code: 'error_database_schema_mismatch', retry: 'permanent', progress: 'refused' },
  '42703': { code: 'error_database_schema_mismatch', retry: 'permanent', progress: 'refused' },
  '42501': { code: 'error_database_permission_denied', retry: 'permanent', progress: 'refused' },
  '53100': { code: 'error_database_unavailable', retry: 'permanent', progress: 'refused' },
  '22P02': { code: 'error_database_invalid_value', retry: 'permanent', progress: 'refused' },
  '22P05': { code: 'error_database_invalid_value', retry: 'permanent', progress: 'refused' },
  '22021': { code: 'error_database_invalid_value', retry: 'permanent', progress: 'refused' },
} as const satisfies Record<SQLState, Mapping>;

const lostConnection = {
  connect: { code: 'error_database_unavailable', retry: 'permanent', progress: 'not_sent' },
  statement: {
    code: 'error_database_unavailable',
    retry: 'permanent',
    progress: 'sent_without_answer',
  },
  commit: {
    code: 'error_database_unavailable',
    retry: 'permanent',
    progress: 'sent_without_answer',
  },
} as const satisfies Record<Stage, Mapping>;

const unexpected = {
  code: 'error_database_unexpected',
  retry: 'permanent',
  progress: 'refused',
} as const satisfies Mapping;

const cancelled = {
  code: 'error_database_cancelled',
  retry: 'permanent',
  progress: 'not_sent',
} as const satisfies Mapping;

const connectionCodes: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'EPIPE',
]);

const connectionMessages: ReadonlySet<string> = new Set([
  'Connection terminated unexpectedly',
  'Connection terminated',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
  'Query read timeout',
  'timeout exceeded when trying to connect',
]);

/**
 * Tells whether a string is a server state the table names.
 * @param value A server state.
 * @returns True when the table has a row for it.
 */
function isSQLState(value: string): value is SQLState {
  return Object.hasOwn(sqlStates, value);
}

/**
 * Reads the driver's code from a thrown value.
 * @param thrown What the driver threw.
 * @returns Its string code, if it has one.
 */
function codeOf(thrown: unknown): string | undefined {
  return thrown instanceof Error && 'code' in thrown && typeof thrown.code === 'string'
    ? thrown.code
    : undefined;
}

/**
 * Builds the failure for a mapping row; the driver's message never reaches the text, since it can echo the URL or row values.
 * @param mapping The table row.
 * @param vendorCode The driver's code.
 * @param constraint The constraint the server named, if any.
 * @param cause What the driver threw.
 * @returns The classified failure.
 */
function create(
  mapping: Mapping,
  vendorCode: string | undefined,
  constraint: string | undefined,
  cause: unknown,
): DatabaseFailure {
  return {
    ...problem(errors, mapping.code),
    code: mapping.code,
    retry: mapping.retry,
    progress: mapping.progress,
    vendorCode,
    constraint,
    cause,
  };
}

/**
 * Picks the table row for a server error: a named state, a lost connection (08), or the named fallback.
 * @param state The server state.
 * @param stage Where it failed.
 * @returns The row.
 */
function serverMapping(state: string, stage: Stage): Mapping {
  if (isSQLState(state)) return sqlStates[state];
  return state.startsWith('08') ? lostConnection[stage] : unexpected;
}

/**
 * Maps what the driver threw to a database failure; a server or socket error the table does not name maps to error_database_unexpected, and only a thrown value that did not come from the driver (a non-Error, or an Error with neither a server state nor a system code) is a bug and maps to undefined.
 * @param thrown What the driver threw.
 * @param stage Whether it failed while connecting, during a statement, or during the commit.
 * @returns The classified failure, or undefined for a bug.
 */
export function mapDatabaseFailure(thrown: unknown, stage: Stage): DatabaseFailure | undefined {
  const vendorCode = codeOf(thrown);
  if (thrown instanceof pg.DatabaseError) {
    return create(serverMapping(vendorCode ?? '', stage), vendorCode, thrown.constraint, thrown);
  }
  if (!(thrown instanceof Error)) return undefined;
  if (
    connectionMessages.has(thrown.message) ||
    (vendorCode !== undefined && connectionCodes.has(vendorCode))
  ) {
    return create(lostConnection[stage], vendorCode, undefined, thrown);
  }
  return vendorCode === undefined ? undefined : create(unexpected, vendorCode, undefined, thrown);
}

/**
 * Builds the failure of an operation cancelled before it was sent.
 * @param reason The abort reason.
 * @returns The cancelled failure.
 */
export function cancelledFailure(reason: unknown): DatabaseFailure {
  return create(cancelled, undefined, undefined, reason);
}

/**
 * Marks a temporary failure as one whose retries ran out.
 * @param failure The last attempt's failure.
 * @returns The same failure with retry `exhausted`.
 */
export function exhaustedFailure(failure: DatabaseFailure): DatabaseFailure {
  return { ...failure, retry: 'exhausted' };
}
