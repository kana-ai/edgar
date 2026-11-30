import { describe, expect, test } from 'bun:test';
import { memorySecrets } from '../../src/index';

const signal = new AbortController().signal;
const store = memorySecrets({ 'acme/token': 'acme-value', 'acme/blank': '' });

describe('memorySecrets', () => {
  test('reads a saved value as a secret', async () => {
    const read = await store.read('acme/token', signal);
    expect({
      provider: store.provider,
      value: read.ok ? read.value.reveal() : read.error.code,
    }).toEqual({ provider: 'memory', value: 'acme-value' });
  });

  test.each(['acme/missing', 'acme/blank'])(
    'answers %p as not found, with no value in the failure',
    async (name) => {
      const read = await store.read(name, signal);
      expect(read).toMatchObject({
        ok: false,
        error: {
          code: 'error_secret_not_found',
          kind: 'not_found',
          retry: 'permanent',
          provider: 'memory',
        },
      });
      expect(JSON.stringify(read)).not.toContain('acme-value');
    },
  );
});
