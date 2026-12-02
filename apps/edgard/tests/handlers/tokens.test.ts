import { ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createTokenAuthentication, type FoundToken } from '../../src/handlers/tokens';

const token = `edgar_pat_${'A'.repeat(43)}`;
const owner = { subject: 'subject:ada', email: 'ada@example.com' } as const;

/**
 * Builds the token sign-in over a store that knows one token, and counts the lookups.
 * @param stored What the store holds for the token, or undefined when it holds nothing, as for a revoked token.
 * @returns The sign-in and the lookup count.
 */
function setup(stored: FoundToken | undefined) {
  const looked: Buffer[] = [];
  const authentication = createTokenAuthentication(async (hash) => {
    looked.push(hash);
    return ok(hash.equals(createHash('sha256').update(token).digest()) ? stored : undefined);
  });
  return { authentication, looked };
}

/**
 * Builds the headers of a request with one authorization value.
 * @param value The authorization header, or undefined for none.
 * @returns The headers.
 */
function headersWith(value: string | undefined): Headers {
  return new Headers(value === undefined ? {} : { authorization: value });
}

describe('the access token sign-in', () => {
  test.each([
    ['no header', undefined],
    ['another scheme', `Basic ${token}`],
    ['another prefix', `Bearer edgar_key_${'A'.repeat(43)}`],
    ['a short token', `Bearer ${token.slice(0, -1)}`],
    ['a long token', `Bearer ${token}A`],
    ['two tokens', `Bearer ${token} ${token}`],
  ])('refuses %s without a lookup', async (_case, header) => {
    const { authentication, looked } = setup({ ...owner, access: 'write' });
    const result = await authentication(headersWith(header));
    expect({ code: result.ok ? 'accepted' : result.error.code, looked: looked.length }).toEqual({
      code: 'error_token_invalid',
      looked: 0,
    });
  });

  test('resolves the member of a stored token by the hash of its text, never the text', async () => {
    const { authentication, looked } = setup({ ...owner, access: 'write' });
    const result = await authentication(headersWith(`Bearer ${token}`));
    expect({ result, hex: looked.map((hash) => hash.toString('hex')) }).toEqual({
      result: ok({ ...owner, readOnly: false, viaToken: true }),
      hex: [createHash('sha256').update(token).digest('hex')],
    });
  });

  test('marks the identity of a read token as read only', async () => {
    const { authentication } = setup({ ...owner, access: 'read' });
    expect(await authentication(headersWith(`bearer ${token}`))).toEqual(
      ok({ ...owner, readOnly: true, viaToken: true }),
    );
  });

  test('refuses a token the store does not hold, as a revoked one', async () => {
    const { authentication } = setup(undefined);
    const result = await authentication(headersWith(`Bearer ${token}`));
    expect(result.ok ? 'accepted' : result.error.code).toBe('error_token_invalid');
  });
});
