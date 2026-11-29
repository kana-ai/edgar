import { describe, expect, test } from 'bun:test';
import { codexFailure } from '../../src/adapter/mapping';

const setupFailure = [
  'WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)',
  'Reading additional input from stdin...',
  'Error: failed to initialize in-process app-server client: Operation not permitted (os error 1)',
].join('\n');

describe('codexFailure', () => {
  test('a model at capacity is overloaded, so the fallback model is tried', () => {
    expect(
      codexFailure('Selected model is at capacity. Please try a different model.'),
    ).toMatchObject({
      code: 'error_runtime_overloaded',
      provider: 'codex',
    });
  });

  test('a Codex that cannot set itself up in its sandbox failed before any model request', () => {
    expect(codexFailure(setupFailure)).toMatchObject({
      code: 'error_runtime_setup_failed',
      retry: 'permanent',
      progress: 'not_sent',
      provider: 'codex',
    });
  });

  test('a sign-in failure printed after the alias warning stays unauthenticated', () => {
    const text = `${setupFailure.split('\n')[0] ?? ''}\nunexpected status 401 Unauthorized: invalid_api_key`;
    expect(codexFailure(text).code).toBe('error_runtime_unauthenticated');
  });
});
