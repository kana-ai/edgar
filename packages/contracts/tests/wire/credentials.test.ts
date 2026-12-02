import { describe, expect, it } from 'bun:test';
import { Credential, CredentialInput, WorkspaceKey } from '../../src/wire/credentials';

const authFile = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'a' } }, null, 2);

describe('CredentialInput', () => {
  it('takes an OpenAI subscription as a whole auth.json, line breaks included', () => {
    expect(
      CredentialInput.safeParse({ provider: 'openai', kind: 'subscription', value: authFile })
        .success,
    ).toBe(true);
  });

  it('takes any subscription as a token or a login file, and an API key only as one value with no spaces or line breaks', () => {
    const results = [
      { provider: 'anthropic', kind: 'subscription', value: 'sentinel-token-1' },
      { provider: 'anthropic', kind: 'subscription', value: authFile },
      { provider: 'openai', kind: 'api_key', value: 'sentinel key' },
      { provider: 'openai', kind: 'api_key', value: 'k'.repeat(4097) },
    ].map((input) => CredentialInput.safeParse(input).success);
    expect(results).toEqual([true, true, false, false]);
  });

  it('takes any provider id, and refuses one that is not a lowercase id', () => {
    const results = ['mistral', 'open-router', 'Anthropic', 'an thropic', 'x'].map(
      (provider) =>
        CredentialInput.safeParse({ provider, kind: 'api_key', value: 'sentinel-key-1' }).success,
    );
    expect(results).toEqual([true, true, false, false, false]);
  });

  it('refuses a credential sent to be lent, since no member chooses to lend a key', () => {
    const parsed = CredentialInput.safeParse({
      provider: 'anthropic',
      kind: 'api_key',
      value: 'sentinel-token-1',
      lent: true,
    });
    expect(parsed.error?.issues.map((issue) => issue.code)).toEqual(['unrecognized_keys']);
  });
});

describe('Credential', () => {
  const stored = {
    credentialId: '019ac8a0-0000-7000-8000-000000000001',
    owner: 'ada@example.com',
    provider: 'anthropic',
    kind: 'api_key',
    hint: '4F2a',
    state: 'active',
    limitedUntil: null,
    lastCheckedAt: null,
    createdAt: '2026-11-30T10:00:00.000Z',
  };

  it('shows at most the last four characters of a key as its hint, and no other field', () => {
    const results = [
      stored,
      { ...stored, hint: null },
      { ...stored, hint: '4F2a9' },
      { ...stored, hint: '' },
      { ...stored, value: 'sentinel-key' },
    ].map((credential) => Credential.safeParse(credential).success);
    expect(results).toEqual([true, true, false, false, false]);
  });
});

describe('WorkspaceKey', () => {
  const key = {
    variable: 'OPENAI_API_KEY',
    label: 'OpenAI API key',
    provider: 'openai',
    kind: 'api_key',
    set: true,
    check: { state: 'active', limitedUntil: null, checkedAt: '2026-11-30T10:00:00.000Z' },
  };

  it('takes the name of an environment variable and no field that could carry the value', () => {
    const results = [
      key,
      { ...key, check: null },
      { ...key, variable: 'openai_api_key' },
      { ...key, value: 'sentinel-key' },
      { ...key, hint: '4F2a' },
    ].map((workspaceKey) => WorkspaceKey.safeParse(workspaceKey).success);
    expect(results).toEqual([true, true, false, false, false]);
  });
});
