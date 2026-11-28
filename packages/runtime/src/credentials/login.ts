import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type MappingRow,
  type Problem,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** The ChatGPT backend that serves Codex on a ChatGPT plan, in place of the OpenAI API's `/v1`. */
export const chatgptBackend = 'https://chatgpt.com/backend-api/codex';

/** Where OpenAI renews a ChatGPT login, as the Codex command line does. */
const renewUrl = 'https://auth.openai.com/oauth/token';

/** The OAuth client of the Codex command line, used when a login names none. */
const codexClient = 'app_EMoamEEZ73f0CkXaXp7hrann';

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

const token = z.string().min(1).max(16_384);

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

/** What the renewal endpoint answers: a new access token, and a new refresh token and ID token when it rotates them. */
const renewed = z.looseObject({
  access_token: token,
  refresh_token: token.optional(),
  id_token: token.optional(),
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
export function loginText(login: ChatgptLogin): string {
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
 * Lists every token of a login, so the proxy redacts each one.
 * @param login The login.
 * @returns The ID, access and refresh tokens.
 */
export function loginSecrets(login: ChatgptLogin): readonly string[] {
  return [login.idToken, login.accessToken, login.refreshToken];
}

/**
 * Tells whether a login's access token expires within five minutes, by its `exp` claim; a token with no readable expiry is renewed only after a 401.
 * @param login The login.
 * @param now The current time, in milliseconds.
 * @returns Whether to renew it before use.
 */
export function expiresSoon(login: ChatgptLogin, now: number): boolean {
  const expiry = claimsOf(login.accessToken)?.exp;
  return expiry !== undefined && expiry * 1000 - renewWindow <= now;
}

type RenewCode = 'error_credential_refused' | 'error_credential_check_failed';

/** What each answer of the renewal endpoint means; a status not listed is an unexpected, permanent failure. */
const renewRows: Readonly<Record<string, MappingRow<RenewCode>>> = {
  '400': { code: 'error_credential_refused', retry: 'permanent', progress: 'refused' },
  '401': { code: 'error_credential_refused', retry: 'permanent', progress: 'refused' },
  '403': { code: 'error_credential_refused', retry: 'permanent', progress: 'refused' },
  '429': { code: 'error_credential_check_failed', retry: 'temporary', progress: 'refused' },
  '5xx': { code: 'error_credential_check_failed', retry: 'temporary', progress: 'bad_answer' },
};

/** The row for a status that no other row lists. */
const unexpected: MappingRow<RenewCode> = {
  code: 'error_credential_check_failed',
  retry: 'permanent',
  progress: 'bad_answer',
};

/**
 * Maps a failed renewal answer to its row.
 * @param status The HTTP status.
 * @returns The row.
 */
function renewRow(status: number): MappingRow<RenewCode> {
  return renewRows[String(status)] ?? (status >= 500 ? renewRows['5xx'] : undefined) ?? unexpected;
}

/**
 * Renews a login at OpenAI's token endpoint with its refresh token; the refresh token rotates, so the caller must save the answer before it uses it.
 * @param upstream The fetch the proxy sends through.
 * @param login The login.
 * @param now The current time, in milliseconds.
 * @returns The renewed login, `error_credential_refused` when OpenAI refuses the refresh token, `error_credential_check_failed` on any other answer, or `error_upstream_unreachable`.
 */
export async function renewLogin(
  upstream: (url: string, init: RequestInit) => Promise<Response>,
  login: ChatgptLogin,
  now: number,
): Promise<Result<ChatgptLogin, Problem>> {
  const body = {
    client_id: login.clientId ?? codexClient,
    grant_type: 'refresh_token',
    refresh_token: login.refreshToken,
  };
  const sent = await fromPromise(
    () =>
      upstream(renewUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'manual',
      }),
    (thrown) => thrown,
  );
  if (!sent.ok)
    return err(problem(errors, 'error_upstream_unreachable', { host: 'auth.openai.com' }));
  const { status } = sent.value;
  const text = await fromPromise(
    () => sent.value.text(),
    (thrown) => thrown,
  );
  const facts = { provider: 'openai', status };
  if (status < 200 || status >= 300) return err(problem(errors, renewRow(status).code, facts));
  const json = text.ok
    ? fromThrowing(
        (): unknown => JSON.parse(text.value),
        () => undefined,
      )
    : text;
  const read = json.ok ? renewed.safeParse(json.value) : undefined;
  if (read === undefined || !read.success)
    return err(problem(errors, 'error_credential_check_failed', facts));
  return ok({
    ...login,
    accessToken: read.data.access_token,
    refreshToken: read.data.refresh_token ?? login.refreshToken,
    idToken: read.data.id_token ?? login.idToken,
    renewedAt: new Date(now).toISOString(),
  });
}
