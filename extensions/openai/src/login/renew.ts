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
import { errors, type ProviderLogins } from '@edgar/runtime';
import { z } from 'zod';
import { codexClient, parseLogin, readLogin, toLogin, token, type ChatgptLogin } from './file';

/** Where OpenAI renews a ChatGPT login, as the Codex command line does. */
const renewUrl = 'https://auth.openai.com/oauth/token';

/** What the renewal endpoint answers: a new access token, and a new refresh token and ID token when it rotates them. */
const renewed = z.looseObject({
  access_token: token,
  refresh_token: token.optional(),
  id_token: token.optional(),
});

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

/** How OpenAI's ChatGPT logins are read and renewed: a renewal spends the stored refresh token and keeps the rotated pair. */
export const logins: ProviderLogins = {
  read: readLogin,
  renew: async (upstream, login, now) => {
    const current = parseLogin(login.text);
    if (!current.ok) return current;
    const renewed = await renewLogin(upstream, current.value, now);
    return renewed.ok ? ok(toLogin(renewed.value)) : renewed;
  },
};
