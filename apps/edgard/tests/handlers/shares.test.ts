import { describe, expect, test } from 'bun:test';
import { shareSecrets, titleOf } from '../../src/handlers/shares';

describe('shareSecrets', () => {
  test('lists the credential and declared values of eight characters or more, once', () => {
    const environment = {
      GITHUB_TOKEN: 'ghp_0123456789',
      EDGAR_SECRET_KEY: 'secret-key-value',
      LINEAR_WORKSPACE: 'acme-workspace',
      SHORT_KEY: 'on',
      UNRELATED: 'plain-value-here',
    };
    expect(shareSecrets(environment, ['LINEAR_WORKSPACE', 'GITHUB_TOKEN']).toSorted()).toEqual([
      'acme-workspace',
      'ghp_0123456789',
      'secret-key-value',
    ]);
  });
});

describe('titleOf', () => {
  test('reads the first # heading, and none without one', () => {
    expect(titleOf('intro\n# Notes 2.4\n# Later')).toBe('Notes 2.4');
    expect(titleOf('## Notes\ntext')).toBeNull();
    expect(titleOf('# ')).toBeNull();
  });
});
