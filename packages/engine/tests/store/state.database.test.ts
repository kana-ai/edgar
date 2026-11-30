import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { mountState } from '../../src/store/state';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * The code a failed result carries, or `ok` when it succeeded.
 * @param result The result.
 * @returns The code.
 */
function codeOf(
  result: { readonly ok: true } | { readonly ok: false; readonly error: { readonly code: string } },
): string {
  return result.ok ? 'ok' : result.error.code;
}

describe('mountState', () => {
  test('keeps a written value, and replaces it only for a write that names its version', async () => {
    const state = mountState(database(), 'mail');
    expect(await state.read('sent')).toEqual(ok(null));
    expect(await state.write('sent', ['op-1'], null)).toEqual(ok({ version: 1 }));
    expect(await state.read('sent')).toEqual(ok({ value: ['op-1'], version: 1 }));
    expect(await state.write('sent', ['op-1', 'op-2'], 1)).toEqual(ok({ version: 2 }));
    expect(await state.read('sent')).toEqual(ok({ value: ['op-1', 'op-2'], version: 2 }));
  });

  test('refuses a stale version and a second first write, keeping the value it had', async () => {
    const state = mountState(database(), 'chat');
    await state.write('asks', { open: 1 }, null);
    await state.write('asks', { open: 2 }, 1);
    expect(codeOf(await state.write('asks', { open: 3 }, 1))).toBe(
      'error_extension_state_conflict',
    );
    expect(codeOf(await state.write('asks', { open: 4 }, null))).toBe(
      'error_extension_state_conflict',
    );
    expect(codeOf(await state.write('missing', { open: 5 }, 1))).toBe(
      'error_extension_state_conflict',
    );
    expect(await state.read('asks')).toEqual(ok({ value: { open: 2 }, version: 2 }));
  });

  test('lets one of two writers that read the same version win', async () => {
    const state = mountState(database(), 'race');
    await state.write('count', 0, null);
    const writes = await Promise.all([state.write('count', 1, 1), state.write('count', 2, 1)]);
    expect(writes.map(codeOf).toSorted()).toEqual(['error_extension_state_conflict', 'ok']);
  });

  test('shows a mount only its own keys', async () => {
    const first = mountState(database(), 'first');
    const second = mountState(database(), 'second');
    await first.write('budget', 10, null);
    expect(await second.read('budget')).toEqual(ok(null));
    expect(await second.write('budget', 20, null)).toEqual(ok({ version: 1 }));
    expect(await first.read('budget')).toEqual(ok({ value: 10, version: 1 }));
    expect(await second.read('budget')).toEqual(ok({ value: 20, version: 1 }));
  });

  test('refuses a value that is not JSON or is too large, and a key out of bounds', async () => {
    const state = mountState(database(), 'limits');
    const large = 'x'.repeat(1024 * 1024);
    expect(codeOf(await state.write('big', large, null))).toBe('error_extension_state_invalid');
    expect(codeOf(await state.write('none', undefined, null))).toBe(
      'error_extension_state_invalid',
    );
    expect(codeOf(await state.write('', 1, null))).toBe('error_extension_state_invalid');
    expect(codeOf(await state.write('k'.repeat(201), 1, null))).toBe(
      'error_extension_state_invalid',
    );
    expect(await state.read('big')).toEqual(ok(null));
  });
});
