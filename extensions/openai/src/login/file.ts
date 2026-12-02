import { err, fromThrowing, ok, problem, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors, type Login } from '@edgar/runtime';

/** The OAuth client of the Codex command line, used when a login names none. */
export const codexClient = 'app_EMoamEEZ73f0CkXaXp7hrann';

/** How long before its access token expires a login is renewed, five minutes as in Codex. */
const renewWindow = 300_000;

/** A ChatGPT login from `codex login`: its tokens, the ChatGPT account it acts for, its OAuth client and when it was last renewed. */
export interface ChatgptLogin {
  readonly idToken: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accountId: string;
  readonly clientId: string | undefined;
  readonly renewedAt: string | undefined;
}

export const token = z.string().min(1).max(16_384);

/** A Codex auth.json, or a login as EDGAR stores it: the same shape, with only the fields kept below. */
const authFile = z.looseObject({
  auth_mode: z.string().nullish(),
  tokens: z.looseObject({
    id_token: token,
    access_token: token,
    refresh_token: token,
    account_id: z.string().min(1).nullish(),
    oauth_provenance: z.looseObject({ client_id: z.string().min(1) }).nullish(),
  }),
  last_refresh: z.string().nullish(),
});

/** The claims EDGAR reads from a token, never trusting them for more than routing and timing. */
const claims = z.looseObject({
  exp: z.number().optional(),
  'https://api.openai.com/auth': z
    .looseObject({ chatgpt_account_id: z.string().min(1).optional() })
    .optional(),
});

/**
 * Reads the claims of a JWT without checking its signature.
 * @param jwt The token.
 * @returns The claims, or undefined when it is not a JWT.
 */
function claimsOf(jwt: string): z.infer<typeof claims> | undefined {
  const [, payload, signature] = jwt.split('.');
  if (payload === undefined || signature === undefined) return undefined;
  const decoded = fromThrowing(
    (): unknown => JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    () => undefined,
  );
  const read = decoded.ok ? claims.safeParse(decoded.value) : undefined;
  return read?.success === true ? read.data : undefined;
}

/**
 * Reads a ChatGPT login from the content of a Codex auth.json, or from the form EDGAR stores; an API key in the file is dropped.
 * @param text The JSON text.
 * @returns The login, or `error_credential_login_invalid` naming what is wrong, never a token.
 */
export function parseLogin(text: string): Result<ChatgptLogin, Problem> {
  const invalid = (reason: string) =>
    err(problem(errors, 'error_credential_login_invalid', { reason }));
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  if (!json.ok) return invalid('the value is not JSON');
  const read = authFile.safeParse(json.value);
  if (!read.success) {
    const path = read.error.issues[0]?.path.map(String).join('.') ?? '';
    return invalid(`${path === '' ? 'the file' : path} is missing or not text`);
  }
  const { auth_mode: mode, tokens, last_refresh: renewedAt } = read.data;
  if (mode !== undefined && mode !== null && mode !== 'chatgpt')
    return invalid(`it is a ${mode} login, not a ChatGPT one`);
  const identity = claimsOf(tokens.id_token);
  if (identity === undefined) return invalid('tokens.id_token is not a JWT');
  const accountId =
    tokens.account_id ?? identity['https://api.openai.com/auth']?.chatgpt_account_id;
  if (accountId === undefined) return invalid('it names no ChatGPT account');
  return ok({
    idToken: tokens.id_token,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    accountId,
    clientId: tokens.oauth_provenance?.client_id,
    renewedAt: renewedAt ?? undefined,
  });
}

/**
 * Writes a login in the form EDGAR seals: a ChatGPT auth.json with only the fields it uses.
 * @param login The login.
 * @returns The JSON text.
 */
function loginText(login: ChatgptLogin): string {
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: login.idToken,
      access_token: login.accessToken,
      refresh_token: login.refreshToken,
      account_id: login.accountId,
      ...(login.clientId === undefined ? {} : { oauth_provenance: { client_id: login.clientId } }),
    },
    ...(login.renewedAt === undefined ? {} : { last_refresh: login.renewedAt }),
  });
}

/**
 * Keeps a ChatGPT login as a provider login: signed with its access token for its account, renewed by spending its refresh token, stored with only the fields EDGAR uses, and renewed five minutes before its access token expires, by its `exp` claim; a token with no readable expiry is renewed only after a 401.
 * @param login The login.
 * @returns The provider login.
 */
export function toLogin(login: ChatgptLogin): Login {
  const expiry = claimsOf(login.accessToken)?.exp;
  return {
    accessToken: login.accessToken,
    account: login.accountId,
    renewal: login.refreshToken,
    secrets: [login.idToken, login.accessToken, login.refreshToken],
    text: loginText(login),
    renewBy: expiry === undefined ? undefined : expiry * 1000 - renewWindow,
  };
}

/**
 * Reads a ChatGPT login, as `codex login` writes it or as EDGAR stores it.
 * @param text The login's text.
 * @returns The provider login, or `error_credential_login_invalid`.
 */
export function readLogin(text: string): Result<Login, Problem> {
  const login = parseLogin(text);
  return login.ok ? ok(toLogin(login.value)) : login;
}
