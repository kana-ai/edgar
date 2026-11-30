import { memorySecrets, ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkSecrets } from '../../src/checks/extensions';

const vault = { mountId: 'acme-vault', secrets: () => ok(memorySecrets({})) };

describe('checkSecrets', () => {
  test('names the store in use and its mount, and fails on two providers', () => {
    expect(checkSecrets([{ mountId: 'plain', secrets: undefined }], {})).toEqual([
      { name: 'secrets', status: 'pass', detail: 'environment' },
    ]);
    expect(checkSecrets([vault], {})).toEqual([
      {
        name: 'secrets',
        status: 'pass',
        detail: 'memory from mount acme-vault',
        mount: 'acme-vault',
      },
    ]);
    const [two] = checkSecrets([vault, { ...vault, mountId: 'other' }], {});
    expect([two?.status, two?.code]).toEqual(['fail', 'error_secret_providers_many']);
  });
});
