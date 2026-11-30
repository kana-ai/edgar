import { describe, expect, test } from 'bun:test';
import { environmentSecrets } from '../../src/index';

const signal = new AbortController().signal;
const store = environmentSecrets({
  EDGAR_SECRET_SYM_TOKEN: 'acme-value',
  EDGAR_SECRET_BLANK: '',
  DATABASE_URL: 'postgres-value',
});

describe('environmentSecrets', () => {
  test('reads a secret from its EDGAR_SECRET_ variable', async () => {
    const read = await store.read('SYM_TOKEN', signal);
    expect({
      provider: store.provider,
      value: read.ok ? read.value.reveal() : read.error.code,
    }).toEqual({ provider: 'environment', value: 'acme-value' });
  });

  test.each(['DATABASE_URL', 'MISSING', 'BLANK'])(
    'answers %p as not found, with no value in the failure',
    async (name) => {
      const read = await store.read(name, signal);
      expect(read).toMatchObject({
        ok: false,
        error: {
          code: 'error_secret_not_found',
          kind: 'not_found',
          retry: 'permanent',
          progress: 'not_sent',
          provider: 'environment',
          target: name,
        },
      });
      expect(JSON.stringify(read)).not.toMatch(/acme-value|postgres-value/);
    },
  );

  test.each(['lower', 'A-B', '', `A${'B'.repeat(128)}`])(
    'refuses the name %p before any lookup',
    async (name) => {
      expect(await store.read(name, signal)).toMatchObject({
        ok: false,
        error: {
          code: 'error_secret_name_invalid',
          kind: 'invalid',
          retry: 'permanent',
          progress: 'not_sent',
        },
      });
    },
  );

  test('keeps a refused name out of the failure, since a caller may pass a value by mistake', async () => {
    const read = await store.read('ghp_pasted-token-value', signal);
    expect(read.ok).toBe(false);
    expect(JSON.stringify(read)).not.toContain('pasted-token-value');
  });
});
