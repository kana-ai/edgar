import { err, memorySecrets, ok, problem } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkMembership, checkSecrets } from '../../src/checks/extensions';
import { errors } from '../../src/error';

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

const gate = {
  mountId: 'acme-directory',
  membership: () => ok({ admit: async () => ok(undefined) }),
};

describe('checkMembership', () => {
  test('says anyone joins with no gate, and names the mounts that decide', () => {
    expect(checkMembership([{ mountId: 'plain', membership: undefined }], {})).toEqual([
      { name: 'membership', status: 'pass', detail: 'anyone who signs in becomes a member' },
    ]);
    expect(checkMembership([gate, { ...gate, mountId: 'acme-invites' }], {})).toEqual([
      {
        name: 'membership',
        status: 'pass',
        detail: 'acme-directory, acme-invites decide who becomes a member',
      },
    ]);
  });

  test('fails when a gate cannot be built', () => {
    const broken = {
      mountId: 'broken',
      membership: () =>
        err(
          problem(errors, 'error_database_application_url_unset', {
            variable: 'EDGAR_DATABASE_URL',
          }),
        ),
    };
    const [check] = checkMembership([broken], {});
    expect([check?.status, check?.code]).toEqual(['fail', 'error_database_application_url_unset']);
  });
});
