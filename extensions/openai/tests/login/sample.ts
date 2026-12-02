import { parseLogin, type ChatgptLogin } from '../../src/login/file';

/** The time the tests run at. */
export const now = Date.parse('2026-11-28T10:00:00Z');

/**
 * Builds an unsigned JWT with the given claims.
 * @param claims The payload.
 * @returns The token.
 */
export function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}

/** An ID token that names the ChatGPT account. */
export const idToken = jwt({
  'https://api.openai.com/auth': { chatgpt_account_id: 'account-from-claim' },
});
/** An access token that expires an hour after the tests run. */
export const accessToken = jwt({ exp: now / 1000 + 3600 });

/** A Codex auth.json as `codex login` writes it, with an API key the import must drop. */
export const authFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: 'sentinel-file-api-key',
  tokens: {
    id_token: idToken,
    access_token: accessToken,
    refresh_token: 'sentinel-refresh-1',
    account_id: 'account-1',
    login_owner_id: 'owner-1',
    oauth_provenance: { issuer: 'https://auth.openai.com', client_id: 'client-1' },
  },
  last_refresh: '2026-11-20T10:00:00Z',
};

/**
 * Reads a login a test needs to be valid.
 * @param value The auth.json content.
 * @returns The login.
 */
export function loginOf(value: unknown): ChatgptLogin {
  const parsed = parseLogin(JSON.stringify(value));
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}
