import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, type MemberId, type Problem } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { sealingKey, unseal } from '../../src/credentials/cipher';
import { parseLogin } from '../../src/credentials/login';
import { retireCredential, storeCredential } from '../../src/credentials/records';
import { credentialSecrets, memberCredentials } from '../../src/credentials/sources';
import type { CredentialKind } from '../../src/proxy/credentials';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Reads a key that a test needs to be valid.
 * @param text The key text.
 * @returns The key.
 */
function keyOf(text: string) {
  const parsed = sealingKey(text);
  if (!parsed.ok) throw new Error('the test key does not parse');
  return parsed.value;
}

const key = keyOf(Buffer.alloc(32, 9).toString('base64'));

/**
 * Adds a member.
 * @param name The local part of the member's example.com address.
 * @returns The member's id.
 */
async function member(name: string): Promise<MemberId> {
  const row = await database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

const ada = await member('ada');
const grace = await member('grace');
const linus = await member('linus');
const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();

/**
 * Starts a run with an agent session.
 * @param requester Who started the run, or null for a run a feed started.
 * @returns The run and session ids.
 */
async function session(requester: MemberId | null) {
  const run = await database
    .insertInto('runs')
    .values({
      project_id: project.id,
      workflow: 'card',
      workflow_fingerprint: 'f',
      release: 'r1',
      trigger_key: crypto.randomUUID(),
      title: 'Card',
      budget_micro_usd: 0,
      deadline_at: new Date(Date.now() + 3_600_000),
      settings: jsonb({}),
      input: jsonb({}),
      requested_by: requester,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const step = await database
    .insertInto('steps')
    .values({
      run_id: run.id,
      name: 'implement',
      seq: 1,
      stage: 1,
      kind: 'agent',
      display: 'model',
      max_attempts: 1,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const opened = await database
    .insertInto('sessions')
    .values({
      run_id: run.id,
      step_id: step.id,
      runtime: 'claude-code',
      model: 'claude-sonnet-5-5',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { runId: run.id, sessionId: opened.id };
}

/**
 * Stores a credential a test needs.
 * @param owner Its owner.
 * @param value Its value.
 * @param lent Whether its owner lends it.
 * @param kind How it is sent, an API key by default.
 * @returns Its id.
 */
async function stored(
  owner: MemberId,
  value: string,
  lent: boolean,
  kind: CredentialKind = 'api_key',
): Promise<string> {
  const result = await storeCredential(database, key, {
    member: owner,
    provider: 'anthropic',
    kind,
    value,
    lent,
    checked: { state: 'active' },
    at: new Date(),
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

const adaOwn = await stored(ada, 'sentinel-ada-own', false);
const graceLent = await stored(grace, 'sentinel-grace-lent', true);
await stored(grace, 'sentinel-grace-private', false);
const linusRetired = await stored(linus, 'sentinel-linus-retired', true);
await retireCredential(database, linus, linusRetired);
const graceSubscription = await stored(grace, 'sentinel-grace-subscription', false, 'subscription');
const adaSubscription = await stored(ada, 'sentinel-ada-subscription', false, 'subscription');
const linusSubscription = await stored(linus, 'sentinel-linus-subscription', true, 'subscription');
await retireCredential(database, linus, linusSubscription);

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Builds the content of a Codex auth.json.
 * @param name What its tokens are named after.
 * @param access Its access token.
 * @returns The JSON text.
 */
function authFile(name: string, access = `sentinel-${name}-access`): string {
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: `${part({})}.${part({ sub: name })}.sig`,
      access_token: access,
      refresh_token: `sentinel-${name}-refresh`,
      account_id: `account-${name}`,
    },
  });
}

/**
 * Stores an OpenAI credential a test needs.
 * @param owner Its owner.
 * @param kind A ChatGPT login or an API key.
 * @param value Its value.
 * @returns Its id.
 */
async function storedOpenai(owner: MemberId, kind: CredentialKind, value: string): Promise<string> {
  const result = await storeCredential(database, key, {
    member: owner,
    provider: 'openai',
    kind,
    value,
    lent: false,
    checked: { state: 'active' },
    at: new Date(),
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

await storedOpenai(grace, 'subscription', authFile('grace'));
await storedOpenai(ada, 'api_key', 'sentinel-ada-openai-key');
await storedOpenai(ada, 'subscription', authFile('ada'));

/** A login whose access token expired long ago, so its first use renews it. */
const expired = `${part({ alg: 'none' })}.${part({ exp: 1 })}.sig`;
const linusLogin = await storedOpenai(linus, 'subscription', authFile('linus', expired));

/** Every token the login of linus has held, which a renewal test changes. */
const linusTokens = new Set([
  `${part({})}.${part({ sub: 'linus' })}.sig`,
  expired,
  'sentinel-linus-refresh',
  'sentinel-linus-renewed-access',
  'sentinel-linus-renewed-refresh',
]);

/** Every value but the workspace key answers 429, so one request walks the whole chain. */
const allLimited: Readonly<Record<string, number>> = {
  'sentinel-ada-subscription': 429,
  'sentinel-grace-subscription': 429,
  'sentinel-workspace-token': 429,
  'sentinel-ada-own': 429,
  'sentinel-grace-lent': 429,
};

/**
 * Makes every stored credential that is not retired active again.
 * @returns Once written.
 */
async function rested(): Promise<void> {
  await database
    .updateTable('credentials')
    .set({ state: 'active', limited_until: null })
    .where('state', '<>', 'retired')
    .execute();
}

/**
 * Builds the store of one session over the test database.
 * @param ids The run and session.
 * @param renewal The upstream a ChatGPT login is renewed through.
 * @param lendSubscriptions Whether edgar.toml lets members lend subscriptions.
 * @returns The store, and the problems it reported.
 */
function storeOf(
  ids: { readonly runId: string; readonly sessionId: string },
  renewal: (url: string, init: RequestInit) => Promise<Response> = () =>
    Promise.reject(new TypeError('no renewal expected')),
  lendSubscriptions = false,
) {
  const lost: Problem[] = [];
  const store = memberCredentials({
    database,
    key,
    ...ids,
    providerOf: (host) =>
      host === 'api.anthropic.com' ? 'anthropic' : host === 'api.openai.com' ? 'openai' : undefined,
    workspace: (host) =>
      host === 'api.anthropic.com'
        ? [
            { kind: 'subscription', value: 'sentinel-workspace-token' },
            { kind: 'api_key', value: 'sentinel-workspace' },
          ]
        : [{ kind: 'api_key', value: 'sentinel-openai-workspace' }],
    upstream: renewal,
    lendSubscriptions,
    renewals: new Map(),
    seen: new Set(),
    rests: new Map(),
    lost: (failure) => {
      lost.push(failure);
    },
  });
  return { store, lost };
}

/**
 * Builds an upstream that answers each credential with a status, 200 by default.
 * @param statuses The status per credential value.
 * @returns The sender and the credentials it saw.
 */
function upstream(statuses: Readonly<Record<string, number>> = {}) {
  const seen: string[] = [];
  return {
    seen,
    send: (credential: string, _kind?: CredentialKind, account?: string) => {
      seen.push(account === undefined ? credential : `${credential}@${account}`);
      return Promise.resolve(
        new Response(null, {
          status: statuses[credential] ?? 200,
          headers: { 'retry-after': '600' },
        }),
      );
    },
  };
}

describe('memberCredentials', () => {
  test("sends the requester's own subscription, then the workspace token, then own and lent keys, then the workspace key; never a teammate's subscription", async () => {
    const ids = await session(ada);
    const { store, lost } = storeOf(ids);
    const first = upstream(allLimited);
    await store.use('api.anthropic.com', first.send, 'request-1');
    expect(first.seen).toEqual([
      'sentinel-ada-subscription',
      'sentinel-workspace-token',
      'sentinel-ada-own',
      'sentinel-grace-lent',
      'sentinel-workspace',
    ]);
    expect(lost).toEqual([]);
    await rested();
  });

  test('rests each limited one and records who paid', async () => {
    const ids = await session(ada);
    const { store, lost } = storeOf(ids);
    const first = upstream({ ...allLimited, 'sentinel-grace-lent': 200 });
    await store.use('api.anthropic.com', first.send, 'request-1');
    const second = upstream({ 'sentinel-grace-lent': 429 });
    await store.use('api.anthropic.com', second.send, 'request-2');
    const rows = await database
      .selectFrom('credentials')
      .select(['id', 'state', 'limited_until'])
      .where('id', 'in', [adaOwn, graceLent, adaSubscription])
      .execute();
    const payers = await database
      .selectFrom('credential_usage')
      .select(['request_key', 'credential_id'])
      .where('session_id', '=', ids.sessionId)
      .execute();
    expect(second.seen).toEqual(['sentinel-grace-lent', 'sentinel-workspace']);
    expect(rows.map((row) => row.state)).toEqual(['limited', 'limited', 'limited']);
    expect(rows.every((row) => (row.limited_until?.getTime() ?? 0) > Date.now() + 590_000)).toBe(
      true,
    );
    expect(payers).toEqual([{ request_key: 'request-1', credential_id: graceLent }]);
    expect(lost).toEqual([]);
    await rested();
  });

  test('a 401 marks the credential broken in the database', async () => {
    const ids = await session(ada);
    const { store } = storeOf(ids);
    await store.use(
      'api.anthropic.com',
      upstream({ 'sentinel-ada-subscription': 401 }).send,
      'request-1',
    );
    const row = await database
      .selectFrom('credentials')
      .select('state')
      .where('id', '=', adaSubscription)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('broken');
    await database
      .updateTable('credentials')
      .set({ state: 'active' })
      .where('id', '=', adaSubscription)
      .execute();
  });

  test('a run nobody started uses only lent keys and the workspace credentials, never a member subscription, a private key or a retired one', async () => {
    const { store } = storeOf(await session(null));
    const answers = upstream(allLimited);
    await store.use('api.anthropic.com', answers.send, 'request-1');
    expect(answers.seen).toEqual([
      'sentinel-workspace-token',
      'sentinel-grace-lent',
      'sentinel-workspace',
    ]);
    expect(store.secrets()).toEqual([
      'sentinel-grace-lent',
      'sentinel-workspace-token',
      'sentinel-workspace',
    ]);
    await rested();
  });

  test('with lending of subscriptions on, a teammate serves only with a subscription they lent', async () => {
    const shut = storeOf(await session(ada), undefined, true);
    const before = upstream(allLimited);
    await shut.store.use('api.anthropic.com', before.send, 'request-1');
    await rested();
    await database
      .updateTable('credentials')
      .set({ lent: true })
      .where('id', '=', graceSubscription)
      .execute();
    const open = storeOf(await session(ada), undefined, true);
    const after = upstream(allLimited);
    await open.store.use('api.anthropic.com', after.send, 'request-1');
    const off = storeOf(await session(ada));
    const switchedOff = upstream(allLimited);
    await off.store.use('api.anthropic.com', switchedOff.send, 'request-1');
    await database
      .updateTable('credentials')
      .set({ lent: false })
      .where('id', '=', graceSubscription)
      .execute();
    expect(before.seen.slice(0, 2)).toEqual([
      'sentinel-ada-subscription',
      'sentinel-workspace-token',
    ]);
    expect(after.seen.slice(0, 3)).toEqual([
      'sentinel-ada-subscription',
      'sentinel-grace-subscription',
      'sentinel-workspace-token',
    ]);
    expect(switchedOff.seen).not.toContain('sentinel-grace-subscription');
    expect([...shut.lost, ...open.lost, ...off.lost]).toEqual([]);
    await rested();
  });
});

describe('memberCredentials with ChatGPT logins', () => {
  test("sends the requester's own ChatGPT login with its account, then the API keys, the workspace key last; never a teammate's login", async () => {
    const { store, lost } = storeOf(await session(ada));
    const answers = upstream({
      'sentinel-ada-access': 429,
      'sentinel-grace-access': 429,
      'sentinel-linus-renewed-access': 429,
      'sentinel-ada-openai-key': 429,
    });
    await store.use('api.openai.com', answers.send, 'request-1');
    expect(answers.seen).toEqual([
      'sentinel-ada-access@account-ada',
      'sentinel-ada-openai-key',
      'sentinel-openai-workspace',
    ]);
    expect(lost).toEqual([]);
    await rested();
  });

  test('renews an expired login through the upstream, saves the rotated pair, and sends the new token', async () => {
    const calls: string[] = [];
    const renewal = (url: string) => {
      calls.push(url);
      return Promise.resolve(
        Response.json({
          access_token: 'sentinel-linus-renewed-access',
          refresh_token: 'sentinel-linus-renewed-refresh',
        }),
      );
    };
    const { store } = storeOf(await session(linus), renewal);
    const answers = upstream();
    await store.use('api.openai.com', answers.send, 'request-1');
    const row = await database
      .selectFrom('credentials')
      .select(['sealed', 'state'])
      .where('id', '=', linusLogin)
      .executeTakeFirstOrThrow();
    const saved = unseal(key, row.sealed, linusLogin);
    expect(calls).toEqual(['https://auth.openai.com/oauth/token']);
    expect(answers.seen).toEqual(['sentinel-linus-renewed-access@account-linus']);
    expect([row.state, saved.ok ? parseLogin(saved.value) : saved]).toMatchObject([
      'active',
      { ok: true, value: { refreshToken: 'sentinel-linus-renewed-refresh' } },
    ]);
    const secrets = new Set(store.secrets());
    expect(
      ['sentinel-linus-renewed-access', 'sentinel-linus-renewed-refresh'].filter(
        (value) => !secrets.has(value),
      ),
    ).toEqual([]);
  });
});

describe('credentialSecrets', () => {
  test('decrypts every stored value, retired ones included, and each token of a ChatGPT login, for redaction', async () => {
    const values = await credentialSecrets(database, key, () => undefined);
    const shown = values.ok ? values.value.filter((value) => !linusTokens.has(value)) : [];
    expect(shown.toSorted()).toEqual(
      [
        `${part({})}.${part({ sub: 'ada' })}.sig`,
        `${part({})}.${part({ sub: 'grace' })}.sig`,
        'sentinel-ada-access',
        'sentinel-ada-openai-key',
        'sentinel-ada-own',
        'sentinel-ada-refresh',
        'sentinel-ada-subscription',
        'sentinel-grace-access',
        'sentinel-grace-lent',
        'sentinel-grace-private',
        'sentinel-grace-refresh',
        'sentinel-grace-subscription',
        'sentinel-linus-retired',
        'sentinel-linus-subscription',
      ].toSorted(),
    );
    expect(values.ok ? values.value.filter((value) => linusTokens.has(value)).length : 0).toBe(3);
  });
});
