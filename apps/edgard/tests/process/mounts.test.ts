import { defineExtension, memorySecrets } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { withSecrets } from '../../src/process/mounts';

const store = memorySecrets({});

const vault = defineExtension({
  name: 'vault',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  secrets: () => store,
});

describe('withSecrets', () => {
  test('gives every mount the workspace store, and refuses two providers', () => {
    const host = { environment: {}, fetch: async () => new Response(null) };
    const one = withSecrets([vault({}, { id: 'acme-vault' })], host);
    const two = withSecrets([vault({}, { id: 'one' }), vault({}, { id: 'two' })], host);
    expect(one.ok ? one.value.secrets : one.error).toBe(store);
    expect(two).toMatchObject({ ok: false, error: [{ code: 'error_secret_providers_many' }] });
  });
});
