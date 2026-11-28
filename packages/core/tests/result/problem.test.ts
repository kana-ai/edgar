import { describe, expect, test } from 'bun:test';
import { fromPromise, fromThrowing, problem, type ErrorCatalog } from '../../src/index';

const catalog = {
  error_missing: { kind: 'not_found', description: '#{name} is missing.', fix: 'Add #{name}.' },
  error_plain: { kind: 'invalid', description: 'Nothing to fill.', fix: 'Do the thing.' },
} as const satisfies ErrorCatalog;

describe('problem', () => {
  test('renders every placeholder from the catalog entry', () => {
    expect(problem(catalog, 'error_missing', { name: 'port' })).toEqual({
      code: 'error_missing',
      kind: 'not_found',
      message: 'port is missing.',
      fix: 'Add port.',
    });
    expect(problem(catalog, 'error_plain').message).toBe('Nothing to fill.');
  });
});

describe('capture', () => {
  test('turns a throw into a mapped value', () => {
    const result = fromThrowing(
      () => {
        throw new Error('bad');
      },
      () => 'mapped',
    );
    expect(result).toEqual({ ok: false, error: 'mapped' });
  });

  test('turns a rejection into a mapped value and keeps a success', async () => {
    expect(
      await fromPromise(
        () => Promise.reject(new Error('bad')),
        () => 'mapped',
      ),
    ).toEqual({
      ok: false,
      error: 'mapped',
    });
    expect(
      await fromPromise(
        () => Promise.resolve(1),
        () => 'mapped',
      ),
    ).toEqual({ ok: true, value: 1 });
  });
});
