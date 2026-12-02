import { err, fromPromise, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import type { ModelProvider, ProviderCredential } from '../port/provider';
import { limitedUntil } from './rotation';

/** What a check found: the credential works, or works but is limited until a time. */
export type Checked =
  | { readonly state: 'active' }
  | { readonly state: 'limited'; readonly until: Date };

/**
 * Checks a credential with the provider's smallest model call through the proxy's own upstream; the answer's body is dropped unread. A credential the provider checks by reading it, such as a ChatGPT login, makes no call.
 * @param upstream The upstream the proxy sends through.
 * @param provider The credential's provider.
 * @param credential The credential.
 * @param now The current time, in milliseconds.
 * @returns Active, limited until its reset, the provider's problem with a credential it cannot read, `error_credential_refused` on a 401 or 403, `error_credential_check_failed` on any other status, or `error_upstream_unreachable`.
 */
export async function checkCredential(
  upstream: (url: string, init: RequestInit) => Promise<Response>,
  provider: Pick<ModelProvider, 'id' | 'probe' | 'limits'>,
  credential: ProviderCredential,
  now: number,
): Promise<Result<Checked, Problem>> {
  const request = provider.probe(credential);
  if (!request.ok) return request;
  if (request.value === undefined) return ok({ state: 'active' });
  const { url, body } = request.value;
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...request.value.headers },
    body,
    redirect: 'manual',
  };
  const sent = await fromPromise(
    () => upstream(url, init),
    (thrown) => thrown,
  );
  const host = new URL(url).host;
  if (!sent.ok) return err(problem(errors, 'error_upstream_unreachable', { host }));
  const { status, headers } = sent.value;
  await fromPromise(
    async () => sent.value.body?.cancel(),
    (thrown) => thrown,
  );
  if (status >= 200 && status < 300) return ok({ state: 'active' });
  if (status === 429)
    return ok({ state: 'limited', until: limitedUntil(headers, now, provider.limits.reset) });
  const facts = { provider: provider.id, status };
  return err(
    status === 401 || status === 403
      ? problem(errors, 'error_credential_refused', facts)
      : problem(errors, 'error_credential_check_failed', facts),
  );
}
