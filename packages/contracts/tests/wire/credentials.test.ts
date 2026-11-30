import { describe, expect, it } from 'bun:test';
import { CredentialInput } from '../../src/wire/credentials';

const authFile = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'a' } }, null, 2);

describe('CredentialInput', () => {
  it('takes an OpenAI subscription as a whole auth.json, line breaks included', () => {
    expect(
      CredentialInput.safeParse({ provider: 'openai', kind: 'subscription', value: authFile })
        .success,
    ).toBe(true);
  });

  it('still takes any other credential as one value with no spaces or line breaks', () => {
    const results = [
      { provider: 'anthropic', kind: 'subscription', value: 'sentinel-token-1' },
      { provider: 'anthropic', kind: 'subscription', value: authFile },
      { provider: 'openai', kind: 'api_key', value: 'sentinel key' },
      { provider: 'openai', kind: 'api_key', value: 'k'.repeat(4097) },
    ].map((input) => CredentialInput.safeParse(input).success);
    expect(results).toEqual([true, false, false, false]);
  });

  it("refuses a credential sent to be lent, since a key pays only for its owner's runs", () => {
    const parsed = CredentialInput.safeParse({
      provider: 'anthropic',
      kind: 'api_key',
      value: 'sentinel-token-1',
      lent: true,
    });
    expect(parsed.error?.issues.map((issue) => issue.code)).toEqual(['unrecognized_keys']);
  });
});
