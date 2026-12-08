import { localScope, resolveScope, rolesOf } from '@edgar/access';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import { AccessSection } from '@edgar/configuration';
import { CredentialInput, Credentials, createClient } from '@edgar/contracts';
import { memberId, ok } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createCredentialsAdd,
  createCredentialsList,
  createCredentialsRemove,
  createCredentialsTest,
  type CredentialsDependencies,
} from '../../src/handlers/credentials';
import type { HandlerContext } from '../../src/http/pipeline';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const sentinel = 'sentinel-member-token-a71f';
const access = AccessSection.parse({
  default_role: 'none',
  grants: [
    { email: 'ada@example.com', role: 'operator' },
    { email: 'grace@example.com', role: 'viewer' },
    { email: 'amy@example.com', role: 'admin' },
    { email: 'joan@example.com', role: 'admin' },
  ],
});

/**
 * Adds a member and opens their scope, the way the pipeline does.
 * @param name The local part of their example.com address.
 * @returns The handler context.
 */
async function signedIn(name: string): Promise<HandlerContext> {
  const email = `${name}@example.com`;
  const row = await database
    .insertInto('members')
    .values({ identity: name, email, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  const scope = await resolveScope(
    {
      authentications: [async () => ok({ subject: name, email })],
      members: async () => ok({ id: memberId.parse(row.id), roles: rolesOf(access, email) }),
      refused: () => undefined,
    },
    new Request('http://localhost/v1/credentials'),
  );
  if (!scope.ok) throw new Error(scope.error.code);
  return { scope: scope.value, signal: new AbortController().signal };
}

const ada = await signedIn('ada');
const grace = await signedIn('grace');
const amy = await signedIn('amy');
const joan = await signedIn('joan');
const local: HandlerContext = { scope: localScope(), signal: new AbortController().signal };

/**
 * Builds the handlers over an upstream that answers one status.
 * @param status The status the provider answers.
 * @param secretKey EDGAR_SECRET_KEY as set, or null when it is not.
 * @param body The body the provider answers.
 * @returns The handlers and the URLs called.
 */
function handlers(
  status: number,
  secretKey: string | null = Buffer.alloc(32, 5).toString('base64'),
  body = '{}',
) {
  const calls: string[] = [];
  const dependencies: CredentialsDependencies = {
    database,
    secretKey: secretKey ?? undefined,
    providers: [anthropic, openai],
    upstream: (url) => {
      calls.push(url);
      return Promise.resolve(new Response(body, { status, headers: { 'retry-after': '60' } }));
    },
  };
  return {
    calls,
    add: createCredentialsAdd(dependencies),
    list: createCredentialsList(dependencies),
    remove: createCredentialsRemove(dependencies),
    check: createCredentialsTest(dependencies),
  };
}

const input = {
  provider: 'anthropic',
  kind: 'subscription',
  value: sentinel,
} as const;

/**
 * Stores a credential a test needs, as a member.
 * @param context Who stores it.
 * @returns Its id.
 */
async function added(context: HandlerContext): Promise<string> {
  const result = await handlers(200).add(input, context);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.credentialId;
}

describe('the credential routes', () => {
  test('add checks the value with one call, stores it, and never returns it', async () => {
    const routes = handlers(200);
    const result = await routes.add(input, ada);
    expect(result).toMatchObject({
      ok: true,
      value: { owner: 'ada@example.com', state: 'active', kind: 'subscription' },
    });
    expect(JSON.stringify(result)).not.toContain(sentinel);
    expect(routes.calls).toEqual(['https://api.anthropic.com/v1/messages']);
  });

  test('add refuses a value the provider refuses, and stores nothing', async () => {
    const before = await database.selectFrom('credentials').select('id').execute();
    const result = await handlers(401).add(input, grace);
    const after = await database.selectFrom('credentials').select('id').execute();
    expect(result).toMatchObject({ ok: false, error: { code: 'error_credential_refused' } });
    expect(after.length).toBe(before.length);
  });

  test('add without a usable EDGAR_SECRET_KEY, for a provider no mounted runtime uses, with a token that is not one value, for an OpenAI subscription that is not a ChatGPT login, or from the local socket is refused before any call', async () => {
    const routes = handlers(200, null);
    const results = [
      await routes.add(input, ada),
      await handlers(200, 'c2hvcnQ=').add(input, ada),
      await handlers(200).add({ ...input, provider: 'mistral' }, ada),
      await handlers(200).add({ ...input, value: 'sentinel token\nsecond line' }, ada),
      await handlers(200).add({ ...input, provider: 'openai' }, ada),
      await handlers(200).add(input, local),
    ];
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_credential_key_missing',
      'error_credential_key_invalid',
      'error_provider_not_mounted',
      'error_credential_value_invalid',
      'error_credential_login_invalid',
      'error_credential_member_only',
    ]);
    expect(routes.calls).toEqual([]);
  });

  test("a member cannot remove someone else's credential, and removes their own", async () => {
    const id = await added(ada);
    const routes = handlers(200);
    const refused = await routes.remove({ credentialId: id }, grace);
    const removed = await routes.remove({ credentialId: id }, ada);
    expect([refused, removed]).toMatchObject([
      { ok: false, error: { code: 'error_credential_not_found' } },
      { ok: true, value: { credentialId: id, state: 'retired' } },
    ]);
  });

  test("every member lists only their own, an admin too, and the host's local socket is refused", async () => {
    await added(ada);
    await added(grace);
    const routes = handlers(200);
    const owners = async (context: HandlerContext) => {
      const listed = await routes.list({}, context);
      return listed.ok
        ? [...new Set(listed.value.credentials.map((entry) => entry.owner))].toSorted()
        : listed.error.code;
    };
    expect(await owners(grace)).toEqual(['grace@example.com']);
    expect(await owners(amy)).toEqual([]);
    expect(await owners(local)).toBe('error_credential_member_only');
  });

  test('list names the mounted providers a credential may be stored for, and which take a login file as a subscription', async () => {
    const listed = await handlers(200).list({}, joan);
    if (!listed.ok) throw new Error(listed.error.code);
    expect(listed.value.providers).toEqual([
      {
        id: 'anthropic',
        name: 'Anthropic',
        labels: { api_key: 'Anthropic API key', subscription: 'Claude subscription' },
        subscription: 'token',
      },
      {
        id: 'openai',
        name: 'OpenAI',
        labels: { api_key: 'OpenAI API key', subscription: 'ChatGPT login' },
        subscription: 'login',
      },
    ]);
    expect(Credentials.parse(listed.value)).toEqual(listed.value);
  });

  test('add and list show an API key by its last four characters only, and a subscription with no hint', async () => {
    const apiKey = 'sentinel-api-key-value-4F2a';
    const routes = handlers(200);
    const stored = await routes.add(
      { provider: 'anthropic', kind: 'api_key', value: apiKey },
      joan,
    );
    await routes.add(input, joan);
    const listed = await routes.list({}, joan);
    if (!listed.ok) throw new Error(listed.error.code);
    expect(stored).toMatchObject({ ok: true, value: { kind: 'api_key', hint: '4F2a' } });
    expect(listed.value.credentials.map((entry) => [entry.kind, entry.hint])).toEqual([
      ['api_key', '4F2a'],
      ['subscription', null],
    ]);
    expect(Credentials.parse(listed.value)).toEqual(listed.value);
    expect(JSON.stringify([stored, listed])).not.toContain('sentinel-api-key');
  });

  test('add reads a ChatGPT login with no call and stores it; test renews it, and a refused renewal marks it broken', async () => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const value = JSON.stringify(
      {
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
          id_token: `${part({})}.${part({})}.sig`,
          access_token: 'sentinel-chatgpt-access',
          refresh_token: 'sentinel-chatgpt-refresh',
          account_id: 'account-1',
        },
      },
      null,
      2,
    );
    const routes = handlers(200);
    const result = await routes.add({ ...input, provider: 'openai', value }, ada);
    if (!result.ok) throw new Error(result.error.code);
    const id = result.value.credentialId;
    const renewed = handlers(200, undefined, JSON.stringify({ access_token: 'sentinel-access-2' }));
    const active = await renewed.check({ credentialId: id }, ada);
    const broken = await handlers(400).check({ credentialId: id }, ada);
    expect(JSON.stringify(result)).not.toContain('sentinel-chatgpt');
    expect([routes.calls, renewed.calls]).toEqual([[], ['https://auth.openai.com/oauth/token']]);
    expect([active, broken]).toMatchObject([
      { ok: true, value: { state: 'active', provider: 'openai', kind: 'subscription' } },
      { ok: true, value: { state: 'broken' } },
    ]);
  });

  test('add takes a ChatGPT login file sent the way Settings sends it, line breaks and all, and refuses a file that is not a login', async () => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const login = `${JSON.stringify(
      {
        auth_mode: 'chatgpt',
        tokens: {
          id_token: `${part({})}.${part({})}.sig`,
          access_token: 'sentinel-settings-access',
          refresh_token: 'sentinel-settings-refresh',
          account_id: 'account-2',
        },
      },
      null,
      2,
    )}\n`;
    const routes = handlers(200);
    const added: string[] = [];
    const settings = createClient({
      origin: 'https://edgar.test',
      fetch: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          const sent = CredentialInput.safeParse(JSON.parse(await new Response(init?.body).text()));
          const result = sent.success ? await routes.add(sent.data, grace) : undefined;
          added.push(result === undefined ? 'unparsed' : result.ok ? 'ok' : result.error.code);
          return Response.json(
            { ok: false, error: { code: 'unavailable', message: 'Not here.' } },
            { status: 503 },
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });
    await settings.call('credentialsAdd', {
      provider: 'openai',
      kind: 'subscription',
      value: login,
    });
    await settings.call('credentialsAdd', {
      provider: 'openai',
      kind: 'subscription',
      value: '{\n  "auth_mode": "apikey",\n  "OPENAI_API_KEY": "sentinel-not-a-login"\n}\n',
    });
    expect([added, routes.calls]).toEqual([['ok', 'error_credential_login_invalid'], []]);
  });

  test('test records a refused credential as broken and a limited one until its reset', async () => {
    const id = await added(ada);
    const broken = await handlers(401).check({ credentialId: id }, ada);
    const limited = await handlers(429).check({ credentialId: id }, ada);
    const someoneElse = await handlers(200).check({ credentialId: id }, grace);
    expect([broken, limited, someoneElse]).toMatchObject([
      { ok: true, value: { state: 'broken' } },
      { ok: true, value: { state: 'limited' } },
      { ok: false, error: { code: 'error_credential_not_found' } },
    ]);
    expect(limited.ok && limited.value.limitedUntil !== null).toBe(true);
  });
});
