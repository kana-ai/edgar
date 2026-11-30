import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  defineExtension,
  memorySecrets,
  workspaceSecrets,
  type MountContext,
} from '../../src/index';

const host: MountContext = { environment: {}, fetch: async () => new Response(null) };
const store = memorySecrets({ ACME_TOKEN: 'saved' });
const given: string[] = [];

const vault = defineExtension({
  name: 'vault',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  secrets: (context) => {
    given.push(context.secrets.provider);
    return store;
  },
});

const plain = defineExtension({
  name: 'plain',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
});

describe('workspaceSecrets', () => {
  test('picks the host environment when no mount provides a store', () => {
    const picked = workspaceSecrets([plain()], host);
    expect(picked.ok ? [picked.value.store.provider, picked.value.mount] : picked.error).toEqual([
      'environment',
      undefined,
    ]);
  });

  test('picks the one provider, which itself reads the host environment', () => {
    given.length = 0;
    const picked = workspaceSecrets([plain(), vault({}, { id: 'acme-vault' })], host);
    expect(picked).toEqual({ ok: true, value: { store, mount: 'acme-vault' } });
    expect(given).toEqual(['environment']);
  });

  test('refuses two providers', () => {
    expect(
      workspaceSecrets([vault({}, { id: 'one' }), vault({}, { id: 'two' })], host),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_secret_providers_many', kind: 'invalid' },
    });
  });
});
