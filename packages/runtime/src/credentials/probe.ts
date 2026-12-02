import { err, fromPromise, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import { parseLogin } from './login';
import { authorize, type CredentialKind } from '../proxy/credentials';
import { subscriptionSystem } from '../proxy/request';
import type { Vendor } from '../port/provider';
import { limitedUntil } from './rotation';

/** A credential to check, before it is stored or when its owner asks. */
export interface Probe {
  readonly provider: Vendor;
  readonly kind: CredentialKind;
  readonly value: string;
}

/** What a check found: the credential works, or works but is limited until a time. */
export type Checked =
  | { readonly state: 'active' }
  | { readonly state: 'limited'; readonly until: Date };

/**
 * Builds the smallest model call each provider answers: one output token from Anthropic's smallest model, sixteen from OpenAI's.
 * @param probe The credential.
 * @returns The URL and the request.
 */
function checkRequest(probe: Probe): { readonly url: string; readonly init: RequestInit } {
  const headers = new Headers({ 'content-type': 'application/json' });
  authorize(headers, probe.provider, probe.value, probe.kind);
  if (probe.provider === 'openai') {
    const body = { model: 'gpt-5-nano', input: 'Say ok.', max_output_tokens: 16, store: false };
    return {
      url: 'https://api.openai.com/v1/responses',
      init: { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' },
    };
  }
  headers.set('anthropic-version', '2023-06-01');
  const body = {
    model: 'claude-haiku-4-5',
    max_tokens: 1,
    messages: [{ role: 'user', content: 'Say ok.' }],
    ...(probe.kind === 'subscription' ? { system: subscriptionSystem } : {}),
  };
  return {
    url: 'https://api.anthropic.com/v1/messages',
    init: { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' },
  };
}

/**
 * Checks a credential with one tiny model call through the proxy's own upstream; the answer's body is dropped unread. A ChatGPT login is only read here, since renewing it rotates its refresh token: its first use, or a test of the stored login, renews it.
 * @param upstream The upstream the proxy sends through.
 * @param probe The credential.
 * @param now The current time, in milliseconds.
 * @returns Active, limited until its reset, `error_credential_login_invalid` for an OpenAI subscription that is not a ChatGPT login, `error_credential_refused` on a 401 or 403, `error_credential_check_failed` on any other status, or `error_upstream_unreachable`.
 */
export async function checkCredential(
  upstream: (url: string, init: RequestInit) => Promise<Response>,
  probe: Probe,
  now: number,
): Promise<Result<Checked, Problem>> {
  if (probe.provider === 'openai' && probe.kind === 'subscription') {
    const login = parseLogin(probe.value);
    return login.ok ? ok({ state: 'active' }) : login;
  }
  const request = checkRequest(probe);
  const sent = await fromPromise(
    () => upstream(request.url, request.init),
    (thrown) => thrown,
  );
  const host = new URL(request.url).host;
  if (!sent.ok) return err(problem(errors, 'error_upstream_unreachable', { host }));
  const { status, headers } = sent.value;
  await fromPromise(
    async () => sent.value.body?.cancel(),
    (thrown) => thrown,
  );
  if (status >= 200 && status < 300) return ok({ state: 'active' });
  if (status === 429) return ok({ state: 'limited', until: limitedUntil(headers, now) });
  const facts = { provider: probe.provider, status };
  return err(
    status === 401 || status === 403
      ? problem(errors, 'error_credential_refused', facts)
      : problem(errors, 'error_credential_check_failed', facts),
  );
}
