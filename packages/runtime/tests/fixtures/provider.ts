import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../../src/error';
import {
  defineProvider,
  type Login,
  type ModelProvider,
  type ProviderLogins,
  type UsageFold,
} from '../../src/port/provider';
import type { ProxyRoute } from '../../src/proxy/server';

/** The token counts a captured stream event carries. */
const counts = z.object({ input_tokens: z.int().optional(), output_tokens: z.int().optional() });

/** A captured stream event: the start names the model and the first counts, a delta updates them. */
const StreamEvent = z.object({
  type: z.string(),
  message: z.object({ model: z.string(), usage: counts }).optional(),
  usage: counts.optional(),
});

/** The usage fold the proxy tests meter the captured stream with, as a provider gives the proxy its own. */
const streamFold: UsageFold = (usage, payload) => {
  const event = StreamEvent.safeParse(payload);
  if (!event.success) return usage;
  const fields = event.data.message?.usage ?? event.data.usage;
  if (fields === undefined) return usage;
  return {
    ...usage,
    model: event.data.message?.model ?? usage.model,
    inputTokens: fields.input_tokens ?? usage.inputTokens,
    outputTokens: fields.output_tokens ?? usage.outputTokens,
    complete: usage.complete || event.data.type === 'message_delta',
  };
};

/** The body the test provider's calls accept: any object that names a model. */
const named = z.looseObject({ model: z.string() });

/**
 * Builds the provider the proxy tests route through: a metered call and a free token count, a subscription signed as a bearer and an API key in x-api-key, the account of a login in its own header, and the body sent as it came.
 * @param prefix The proxy path its calls arrive under.
 * @param host Its upstream host.
 * @returns The route.
 */
export function testRoute(prefix: string, host: string): ProxyRoute {
  return {
    prefix,
    host,
    usage: streamFold,
    calls: new Map([
      ['/v1/messages', { body: named, metered: true }],
      ['/v1/messages/count_tokens', { body: named, metered: false }],
    ]),
    outgoing: (request, credential) => ({
      url: `https://${host}${request.call}${request.search}`,
      headers: {
        ...(credential.kind === 'subscription'
          ? { authorization: `Bearer ${credential.value}` }
          : { 'x-api-key': credential.value }),
        ...(credential.account === undefined ? {} : { 'x-account': credential.account }),
      },
      body: request.body,
    }),
  };
}

/**
 * Defines a whole model provider on the test route.
 * @param id Its id.
 * @param aliases The model ids its short model names stand for.
 * @returns The provider.
 */
export function testProvider(
  id: string,
  aliases: ReadonlyMap<string, string> = new Map(),
): ModelProvider {
  return defineProvider({
    ...testRoute(`/${id}`, `api.${id}.test`),
    id,
    base: `/${id}`,
    name: id,
    labels: { api_key: `${id} API key`, subscription: `${id} plan` },
    aliases,
    variables: { baseUrl: 'MODEL_BASE_URL', apiKey: 'MODEL_API_KEY', subscriptions: [] },
    probe: () => ok(undefined),
    limits: { perModel: false, reset: () => undefined },
  });
}

/** The login file the test provider reads: its tokens, the account it acts for, and when it should be renewed; any other field, such as an API key, is dropped. */
const TestLoginFile = z.object({
  id: z.string(),
  access: z.string(),
  refresh: z.string(),
  account: z.string(),
  renewBy: z.number().optional(),
});

/** What the test provider's renewal endpoint answers: a new access token, and a new refresh token when it rotates it. */
const TestRenewed = z.object({ access: z.string(), refresh: z.string().optional() });

/** Where the test provider renews a login. */
export const testRenewUrl = 'https://login.test/renew';

/**
 * Writes a login file of the test provider, with an API key its stored form must drop.
 * @param name What its tokens and account are named after.
 * @param renewBy When it should be renewed, in milliseconds, or never.
 * @returns The file's text.
 */
export function testLoginFile(name: string, renewBy?: number): string {
  return JSON.stringify({
    id: `sentinel-${name}-id`,
    access: `sentinel-${name}-access`,
    refresh: `sentinel-${name}-refresh`,
    account: `account-${name}`,
    ...(renewBy === undefined ? {} : { renewBy }),
    apiKey: 'sentinel-file-api-key',
  });
}

/**
 * Keeps a test login file as a provider login.
 * @param file The file.
 * @returns The login.
 */
function testLogin(file: z.infer<typeof TestLoginFile>): Login {
  return {
    accessToken: file.access,
    account: file.account,
    renewal: file.refresh,
    secrets: [file.id, file.access, file.refresh],
    text: JSON.stringify(file),
    renewBy: file.renewBy,
  };
}

/**
 * Reads a test login file.
 * @param text The file's text.
 * @returns The file, or `error_credential_login_invalid`.
 */
function testFileOf(text: string): Result<z.infer<typeof TestLoginFile>, Problem> {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const file = json.ok ? TestLoginFile.safeParse(json.value) : undefined;
  if (file?.success !== true)
    return err(problem(errors, 'error_credential_login_invalid', { reason: 'not a test login' }));
  return ok(file.data);
}

/** How the test provider reads its logins, and renews one by posting its refresh token to its renewal endpoint. */
export const testLogins: ProviderLogins = {
  read: (text) => {
    const file = testFileOf(text);
    return file.ok ? ok(testLogin(file.value)) : file;
  },
  renew: async (upstream, login) => {
    const current = testFileOf(login.text);
    if (!current.ok) return current;
    const sent = await fromPromise(
      () => upstream(testRenewUrl, { method: 'POST', body: login.renewal }),
      (thrown) => thrown,
    );
    if (!sent.ok) return err(problem(errors, 'error_upstream_unreachable', { host: 'login.test' }));
    const { status } = sent.value;
    if (status !== 200)
      return err(problem(errors, 'error_credential_refused', { provider: 'test', status }));
    const answer = await fromPromise(
      (): Promise<unknown> => sent.value.json(),
      () => undefined,
    );
    const body = TestRenewed.safeParse(answer.ok ? answer.value : undefined);
    if (!body.success)
      return err(problem(errors, 'error_credential_check_failed', { provider: 'test', status }));
    const { renewBy: _renewBy, ...file } = current.value;
    return ok(
      testLogin({ ...file, access: body.data.access, refresh: body.data.refresh ?? file.refresh }),
    );
  },
};
