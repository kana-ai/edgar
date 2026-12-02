import { ok, type Problem, type Result } from '@edgar/core';
import type { Outgoing, ProviderCredential, ProviderRequest } from '@edgar/runtime';
import { readLogin } from '../login/file';

/** OpenAI's API host. */
export const host = 'api.openai.com';

/** The ChatGPT backend that takes a Responses call made on a member's ChatGPT login, with the body Codex sends unchanged. */
const chatgptBackend = 'https://chatgpt.com/backend-api/codex';

/**
 * Reads the auth headers of a credential: a bearer, and for a ChatGPT login its account and the originator Codex names.
 * @param credential The credential.
 * @returns The headers.
 */
function signed(credential: ProviderCredential): Record<string, string> {
  const bearer = { authorization: `Bearer ${credential.value}` };
  if (credential.kind !== 'subscription' || credential.account === undefined) return bearer;
  return { ...bearer, 'chatgpt-account-id': credential.account, originator: 'codex_cli_rs' };
}

/**
 * Signs an admitted Responses call: an API key goes to the OpenAI API, a ChatGPT login to the ChatGPT backend; no client header passes.
 * @param request The admitted request.
 * @param credential The credential to sign with.
 * @returns What to send.
 */
export function outgoing(request: ProviderRequest, credential: ProviderCredential): Outgoing {
  const url =
    credential.kind === 'subscription'
      ? `${chatgptBackend}${request.call.replace(/^\/v1/, '')}${request.search}`
      : `https://${host}${request.call}${request.search}`;
  return { url, headers: signed(credential), body: request.body };
}

/**
 * Builds the smallest Responses call that proves an API key works; a ChatGPT login is checked by reading it, since renewing it would rotate its refresh token.
 * @param credential The credential.
 * @returns The call, none for a readable login, or why the login cannot be read.
 */
export function probe(credential: ProviderCredential): Result<Outgoing | undefined, Problem> {
  if (credential.kind === 'subscription') {
    const login = readLogin(credential.value);
    return login.ok ? ok(undefined) : login;
  }
  const body = { model: 'gpt-5-nano', input: 'Say ok.', max_output_tokens: 16, store: false };
  return ok({
    url: `https://${host}/v1/responses`,
    headers: signed(credential),
    body: JSON.stringify(body),
  });
}
