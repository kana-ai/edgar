import { describe, expect, it } from 'bun:test';
import {
  AccessTokenCreated,
  Credential,
  CredentialInput,
  RedirectUri,
  TokenInput,
  WorkspaceKey,
} from '../../src/wire/credentials';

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

describe('TokenInput', () => {
  it('takes a trimmed name of 1 to 60 characters and read or write, and refuses anything else', () => {
    const results = [
      { name: ' laptop ', access: 'read' },
      { name: 'x'.repeat(60), access: 'write' },
      { name: '   ', access: 'read' },
      { name: 'x'.repeat(61), access: 'read' },
      { name: 'line\nbreak', access: 'read' },
      { name: 'laptop', access: 'admin' },
    ].map((input) => TokenInput.safeParse(input).success);
    expect(results).toEqual([true, true, false, false, false, false]);
  });
});

describe('AccessTokenCreated', () => {
  it('takes only a token with the edgar_pat_ prefix and 32 bytes of base64url', () => {
    const base = {
      tokenId: '0195f0a0-0000-7000-8000-000000000001',
      name: 'laptop',
      access: 'read',
      createdAt: '2026-01-01T10:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
    };
    const results = [
      `edgar_pat_${'A'.repeat(43)}`,
      `edgar_pat_${'A'.repeat(42)}`,
      'A'.repeat(53),
    ].map((token) => AccessTokenCreated.safeParse({ ...base, token }).success);
    expect(results).toEqual([true, false, false]);
  });
});

describe('RedirectUri', () => {
  it('takes https, plain http on loopback and an app scheme, and refuses any other address', () => {
    const results = [
      'https://chat.example.com/oauth/callback',
      'http://127.0.0.1:33418/callback',
      'http://localhost:4000/callback',
      'http://[::1]/callback',
      'acme-desk://callback.acme/oauth/callback',
      'http://example.com/callback',
      'https://example.com/callback#done',
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'not an address',
    ].map((address) => RedirectUri.safeParse(address).success);
    expect(results).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
