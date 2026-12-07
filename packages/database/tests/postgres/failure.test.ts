import { describe, expect, test } from 'bun:test';
import pg from 'pg';
import { cancelledFailure, exhaustedFailure, mapDatabaseFailure } from '../../src/postgres/failure';

/**
 * Builds a server error the way the driver does.
 * @param code The server state.
 * @returns The driver's error.
 */
function serverError(code: string): pg.DatabaseError {
  const error = new pg.DatabaseError(
    'server said no to postgres://user:secret@host/db',
    0,
    'error',
  );
  error.code = code;
  return error;
}

/**
 * Builds a socket error the way Node does.
 * @param code The system code.
 * @returns The error.
 */
function socketError(code: string): Error {
  return Object.assign(new Error(`connect ${code} postgres://user:secret@host/db`), { code });
}

describe('mapDatabaseFailure', () => {
  test('maps refused logins, missing databases and a starting server from the table', () => {
    expect(mapDatabaseFailure(serverError('28P01'), 'connect')).toMatchObject({
      code: 'error_database_authentication_failed',
      retry: 'permanent',
      progress: 'refused',
      vendorCode: '28P01',
    });
    expect(mapDatabaseFailure(serverError('3D000'), 'connect')?.code).toBe(
      'error_database_not_found',
    );
    expect(mapDatabaseFailure(serverError('57P03'), 'connect')).toMatchObject({
      code: 'error_database_unavailable',
      progress: 'not_sent',
    });
  });

  test('maps lost connections by stage, by code or by the driver message', () => {
    expect(mapDatabaseFailure(socketError('ECONNREFUSED'), 'connect')?.progress).toBe('not_sent');
    expect(
      mapDatabaseFailure(new Error('Connection terminated unexpectedly'), 'statement'),
    ).toMatchObject({
      code: 'error_database_unavailable',
      progress: 'sent_without_answer',
    });
    expect(mapDatabaseFailure(serverError('08006'), 'statement')?.progress).toBe(
      'sent_without_answer',
    );
  });

  test('never copies the driver message, which can hold the password', () => {
    expect(
      JSON.stringify(mapDatabaseFailure(socketError('ENOTFOUND'), 'connect'), [
        'code',
        'message',
        'fix',
      ]),
    ).not.toContain('secret');
  });

  test.each([
    {
      state: '23505',
      code: 'error_database_unique_violation',
      kind: 'conflict',
      retry: 'permanent',
    },
    {
      state: '23503',
      code: 'error_database_foreign_key_violation',
      kind: 'conflict',
      retry: 'permanent',
    },
    {
      state: '23P01',
      code: 'error_database_exclusion_violation',
      kind: 'conflict',
      retry: 'permanent',
    },
    {
      state: '23514',
      code: 'error_database_check_violation',
      kind: 'rejected',
      retry: 'permanent',
    },
    {
      state: '23502',
      code: 'error_database_not_null_violation',
      kind: 'invalid',
      retry: 'permanent',
    },
    {
      state: '40001',
      code: 'error_database_serialization_failure',
      kind: 'conflict',
      retry: 'temporary',
    },
    { state: '40P01', code: 'error_database_deadlock', kind: 'conflict', retry: 'temporary' },
    {
      state: '57014',
      code: 'error_database_statement_timeout',
      kind: 'unavailable',
      retry: 'permanent',
    },
    {
      state: '55P03',
      code: 'error_database_lock_timeout',
      kind: 'unavailable',
      retry: 'permanent',
    },
    { state: '0A000', code: 'error_database_append_only', kind: 'rejected', retry: 'permanent' },
  ])('maps $state to $code, refused and $retry', ({ state, code, kind, retry }) => {
    expect(mapDatabaseFailure(serverError(state), 'statement')).toMatchObject({
      code,
      kind,
      retry,
      progress: 'refused',
      vendorCode: state,
    });
  });

  test('keeps the constraint the server named', () => {
    const error = serverError('23505');
    error.constraint = 'projects_slug_unique';
    expect(mapDatabaseFailure(error, 'statement')?.constraint).toBe('projects_slug_unique');
  });

  test('marks a connection lost during the commit as sent without an answer', () => {
    expect(
      mapDatabaseFailure(new Error('Connection terminated unexpectedly'), 'commit'),
    ).toMatchObject({
      code: 'error_database_unavailable',
      retry: 'permanent',
      progress: 'sent_without_answer',
    });
  });

  test('builds cancelled and exhausted failures from the same table', () => {
    const cancelled = cancelledFailure(new Error('aborted'));
    expect({ cancelled, exhausted: exhaustedFailure(cancelled) }).toMatchObject({
      cancelled: { code: 'error_database_cancelled', retry: 'permanent', progress: 'not_sent' },
      exhausted: { code: 'error_database_cancelled', retry: 'exhausted' },
    });
  });

  test.each([
    { state: '25P03', code: 'error_database_unavailable', progress: 'sent_without_answer' },
    { state: '42P01', code: 'error_database_schema_mismatch', progress: 'refused' },
    { state: '42703', code: 'error_database_schema_mismatch', progress: 'refused' },
    { state: '42501', code: 'error_database_permission_denied', progress: 'refused' },
    { state: '53100', code: 'error_database_unavailable', progress: 'refused' },
    { state: '22P02', code: 'error_database_invalid_value', progress: 'refused' },
    { state: '22P05', code: 'error_database_invalid_value', progress: 'refused' },
    { state: '22021', code: 'error_database_invalid_value', progress: 'refused' },
    { state: '42601', code: 'error_database_unexpected', progress: 'refused' },
  ])('maps $state to $code, permanent and $progress', ({ state, code, progress }) => {
    expect(mapDatabaseFailure(serverError(state), 'statement')).toMatchObject({
      code,
      retry: 'permanent',
      progress,
      vendorCode: state,
    });
  });

  test('maps a socket error the table does not name to the named fallback', () => {
    expect(mapDatabaseFailure(socketError('EPROTO'), 'statement')).toMatchObject({
      code: 'error_database_unexpected',
      retry: 'permanent',
      progress: 'refused',
      vendorCode: 'EPROTO',
    });
  });

  test('treats a thrown value that did not come from the driver as a bug', () => {
    expect(mapDatabaseFailure('not an error', 'statement')).toBeUndefined();
    expect(mapDatabaseFailure(new TypeError('x is undefined'), 'statement')).toBeUndefined();
  });
});
