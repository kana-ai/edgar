import { describe, expect, test } from 'bun:test';
import { err, ok, problem, type Problem } from '@edgar/core';
import {
  defaultRest,
  limitedUntil,
  rotatingStore,
  type Candidate,
  type Mark,
  type RotationPorts,
  type WorkspaceCredential,
} from '../../src/credentials/rotation';
import { loginSecrets, type ChatgptLogin } from '../../src/credentials/login';
import { errors } from '../../src/error';
import { credentialStore, type CredentialKind } from '../../src/proxy/credentials';
import { proxyHandler, type ProxySession } from '../../src/proxy/server';
import { streamFold } from '../fixtures/usage';

const host = 'api.anthropic.com';
const now = Date.parse('2026-11-28T10:00:00Z');

/** A stored credential in the fake database. */
interface Row {
  readonly id: string;
  readonly kind: CredentialKind;
  readonly value: string;
  readonly login?: ChatgptLogin;
  state: Mark['state'];
  until: number;
}

/**
 * Builds fake ports over rows in the order the database gives them, with workspace credentials and a clock a test can move.
 * @param rows The stored credentials.
 * @param workspace The workspace credentials, the workspace key alone by default.
 * @returns The ports, the clock and what they recorded.
 */
function fake(
  rows: Row[],
  workspace: readonly WorkspaceCredential[] = [{ kind: 'api_key', value: 'workspace-key' }],
) {
  const paid: string[] = [];
  const lost: Problem[] = [];
  const clock = { now };
  const ports: RotationPorts = {
    candidates: () =>
      Promise.resolve(
        ok(
          rows
            .filter(
              (row) => row.state === 'active' || (row.state === 'limited' && row.until <= now),
            )
            .map((row): Candidate => ({
              id: row.id,
              kind: row.kind,
              value: row.login?.accessToken ?? row.value,
              limited: row.state === 'limited',
              ...(row.login === undefined ? {} : { login: row.login }),
            })),
        ),
      ),
    workspace: () => workspace,
    mark: (id, mark) => {
      const row = rows.find((entry) => entry.id === id);
      if (row !== undefined) {
        row.state = mark.state;
        row.until = mark.state === 'limited' ? mark.until.getTime() : 0;
      }
      return Promise.resolve(ok(undefined));
    },
    renew: () => Promise.resolve(err(problem(errors, 'error_credential_missing', { host }))),
    renewals: new Map(),
    paid: (id, requestKey) => {
      paid.push(`${id}:${requestKey}`);
      return Promise.resolve(ok(undefined));
    },
    lost: (failure) => {
      lost.push(failure);
    },
    seen: new Set(),
    rests: new Map(),
    now: () => clock.now,
  };
  return { ports, paid, lost, rows, clock };
}

/**
 * Builds an upstream that answers each credential with a status, 200 by default.
 * @param statuses The status per credential value.
 * @returns The sender and the credentials it saw, with their kinds.
 */
function upstream(statuses: Readonly<Record<string, number>> = {}) {
  const seen: string[] = [];
  return {
    seen,
    send: (credential: string, kind?: CredentialKind, account?: string) => {
      seen.push(`${credential}/${kind ?? 'api_key'}${account === undefined ? '' : `@${account}`}`);
      const status = statuses[credential] ?? 200;
      return Promise.resolve(
        new Response(null, { status, headers: status === 429 ? { 'retry-after': '30' } : {} }),
      );
    },
  };
}

const own = (): Row => ({
  id: 'own',
  kind: 'subscription',
  value: 'own-token',
  state: 'active',
  until: 0,
});
const key = (): Row => ({
  id: 'key',
  kind: 'api_key',
  value: 'own-key',
  state: 'active',
  until: 0,
});

describe('rotatingStore', () => {
  test('uses the own credential first and records it as the payer', async () => {
    const world = fake([own(), key()]);
    const answers = upstream();
    const result = await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(answers.seen).toEqual(['own-token/subscription']);
    expect(world.paid).toEqual(['own:r1']);
  });

  test('goes from the subscription to the API key, then the workspace key, as each one is limited', async () => {
    const world = fake([own(), key()]);
    const store = rotatingStore(world.ports);
    const first = upstream({ 'own-token': 429 });
    await store.use(host, first.send, 'r1');
    const second = upstream({ 'own-key': 429 });
    await store.use(host, second.send, 'r2');
    const third = upstream();
    await store.use(host, third.send, 'r3');
    expect([first.seen, second.seen, third.seen]).toEqual([
      ['own-token/subscription', 'own-key/api_key'],
      ['own-key/api_key', 'workspace-key/api_key'],
      ['workspace-key/api_key'],
    ]);
    expect(world.rows.map((row) => [row.id, row.state, row.until - now])).toEqual([
      ['own', 'limited', 30_000],
      ['key', 'limited', 30_000],
    ]);
    expect(world.paid).toEqual(['key:r1']);
  });

  test('walks past every limited candidate in one request, to the workspace key last', async () => {
    const world = fake([own(), key()]);
    const answers = upstream({ 'own-token': 429, 'own-key': 429 });
    const result = await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(answers.seen).toEqual([
      'own-token/subscription',
      'own-key/api_key',
      'workspace-key/api_key',
    ]);
    expect(world.paid).toEqual([]);
  });

  test('tries each candidate once, and the last answer goes back as it came', async () => {
    const world = fake([own(), key()]);
    const answers = upstream({ 'own-token': 429, 'own-key': 401, 'workspace-key': 429 });
    const result = await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 429 } });
    expect(answers.seen).toHaveLength(3);
  });

  test('sends every subscription token before any API key, each once', async () => {
    const world = fake(
      [
        { ...key(), id: 'own-key', value: 'own-key' },
        own(),
        { ...own(), id: 'other', value: 'other-token' },
      ],
      [
        { kind: 'subscription', value: 'pool-1' },
        { kind: 'subscription', value: 'other-token' },
        { kind: 'subscription', value: 'pool-2' },
        { kind: 'api_key', value: 'workspace-key' },
      ],
    );
    const answers = upstream({
      'own-token': 429,
      'other-token': 429,
      'pool-1': 401,
      'pool-2': 429,
      'own-key': 429,
    });
    await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(answers.seen).toEqual([
      'own-token/subscription',
      'other-token/subscription',
      'pool-1/subscription',
      'pool-2/subscription',
      'own-key/api_key',
      'workspace-key/api_key',
    ]);
  });

  test('a limited workspace subscription token rests in memory until its reset, keyed by a hash', async () => {
    const world = fake(
      [],
      [
        { kind: 'subscription', value: 'pool-1' },
        { kind: 'subscription', value: 'pool-2' },
        { kind: 'api_key', value: 'workspace-key' },
      ],
    );
    const store = rotatingStore(world.ports);
    const first = upstream({ 'pool-1': 429, 'pool-2': 401 });
    await store.use(host, first.send, 'r1');
    const second = upstream();
    await store.use(host, second.send, 'r2');
    world.clock.now = now + 30_000;
    const third = upstream();
    await store.use(host, third.send, 'r3');
    expect([first.seen, second.seen, third.seen]).toEqual([
      ['pool-1/subscription', 'pool-2/subscription', 'workspace-key/api_key'],
      ['workspace-key/api_key'],
      ['pool-1/subscription'],
    ]);
    const keys = [...world.ports.rests.keys()];
    expect(keys.every((key) => /^[0-9a-f]{64}$/.test(key))).toBe(true);
    expect([...world.ports.rests.values()].map((until) => until - now)).toEqual([
      30_000, 604_800_000,
    ]);
  });

  test('on a host whose limits hold per model, a 429 rests the credential on that model only', async () => {
    const world = fake([own()], []);
    const ports = { ...world.ports, perModel: (name: string) => name === host };
    const store = rotatingStore(ports);
    const limited = upstream({ 'own-token': 429 });
    const first = await store.use(host, limited.send, 'r1', 'model-main');
    expect(first).toMatchObject({ ok: true, value: { status: 429 } });
    const main = await store.use(host, upstream().send, 'r2', 'model-main');
    expect(main.ok ? undefined : main.error.code).toBe('error_credential_missing');
    const other = upstream();
    const fallback = await store.use(host, other.send, 'r3', 'model-fallback');
    expect(fallback).toMatchObject({ ok: true, value: { status: 200 } });
    expect(other.seen).toEqual(['own-token/subscription']);
    expect(world.rows[0]?.state).toBe('active');
    world.clock.now = now + 30_000;
    expect(await store.use(host, upstream().send, 'r4', 'model-main')).toMatchObject({ ok: true });
  });

  test('a workspace API key never rests, so it still answers when it is the last one', async () => {
    const world = fake([]);
    const store = rotatingStore(world.ports);
    await store.use(host, upstream({ 'workspace-key': 429 }).send, 'r1');
    const later = upstream();
    await store.use(host, later.send, 'r2');
    expect([later.seen, world.ports.rests.size]).toEqual([['workspace-key/api_key'], 0]);
  });

  test('a 401 marks the credential broken and retries with the next one', async () => {
    const world = fake([own(), key()]);
    const answers = upstream({ 'own-token': 401 });
    const result = await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(world.rows[0]?.state).toBe('broken');
    const later = upstream();
    await rotatingStore(world.ports).use(host, later.send, 'r2');
    expect(later.seen).toEqual(['own-key/api_key']);
  });

  test('a limited credential whose reset passed is tried again and marked active when it answers', async () => {
    const world = fake([{ ...own(), state: 'limited', until: now - 1 }]);
    await rotatingStore(world.ports).use(host, upstream().send, 'r1');
    expect(world.rows[0]?.state).toBe('active');
  });

  test('never moves on for other errors', async () => {
    const world = fake([own(), key()]);
    const answers = upstream({ 'own-token': 400 });
    const result = await rotatingStore(world.ports).use(host, answers.send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 400 } });
    expect(answers.seen).toEqual(['own-token/subscription']);
  });

  test('with nothing stored and no workspace key, the request is refused as missing', async () => {
    const world = fake([], []);
    expect(await rotatingStore(world.ports).use(host, upstream().send, 'r1')).toMatchObject({
      ok: false,
      error: { code: 'error_credential_missing' },
    });
  });

  test('an upstream that never answers is one typed failure', async () => {
    const world = fake([own()]);
    const result = await rotatingStore(world.ports).use(
      host,
      () => Promise.reject(new TypeError('fetch failed')),
      'r1',
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_upstream_unreachable' } });
  });

  test('a mark that cannot be written is reported, and the answer still goes back', async () => {
    const world = fake([own()]);
    const ports: RotationPorts = {
      ...world.ports,
      mark: () => Promise.resolve(err(problem(errors, 'error_credential_missing', { host }))),
    };
    const result = await rotatingStore(ports).use(host, upstream({ 'own-token': 429 }).send, 'r1');
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(world.lost.map((failure) => failure.code)).toEqual(['error_credential_missing']);
  });

  test('keeps every value it loaded for redaction and never prints them', async () => {
    const world = fake(
      [own(), key()],
      [
        { kind: 'subscription', value: 'pool-1' },
        { kind: 'api_key', value: 'workspace-key' },
      ],
    );
    const store = rotatingStore(world.ports);
    await store.use(host, upstream().send, 'r1');
    expect(store.secrets()).toEqual(['own-token', 'own-key', 'pool-1', 'workspace-key']);
    expect(JSON.stringify({ store })).toBe('{"store":"[secret]"}');
    expect(Bun.inspect(store)).not.toContain('own-token');
  });
});

/**
 * Builds an unsigned JWT with the given claims.
 * @param claims The payload.
 * @returns The token.
 */
function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}

/**
 * Builds a ChatGPT login whose access token expires a number of seconds from now.
 * @param name What its tokens are named after.
 * @param seconds Its lifetime left.
 * @returns The login.
 */
function chatgpt(name: string, seconds: number): ChatgptLogin {
  return {
    idToken: `${name}-id`,
    accessToken: jwt({ name, exp: now / 1000 + seconds }),
    refreshToken: `${name}-refresh`,
    accountId: 'account-1',
    clientId: undefined,
    renewedAt: undefined,
  };
}

const login = (seconds = 3600): Row => ({
  id: 'login',
  kind: 'subscription',
  value: '',
  login: chatgpt('old', seconds),
  state: 'active',
  until: 0,
});

/**
 * Builds a renewal that answers each call with the next login, and counts the calls.
 * @param answers What each renewal gives.
 * @returns The renewal and its calls.
 */
function renewal(answers: readonly ReturnType<RotationPorts['renew']>[]) {
  const calls: string[] = [];
  return {
    calls,
    renew: (id: string, current: ChatgptLogin) => {
      calls.push(`${id}:${current.refreshToken}`);
      return answers[calls.length - 1] ?? Promise.resolve(ok(current));
    },
  };
}

describe('rotatingStore with ChatGPT logins', () => {
  const fresh = chatgpt('new', 3600);
  const sent = (entry: ChatgptLogin) => `${entry.accessToken}/subscription@account-1`;

  test('sends a ChatGPT login with its account before any API key', async () => {
    const world = fake([{ ...key(), id: 'own-key', value: 'own-key' }, login()]);
    const answers = upstream();
    await rotatingStore(world.ports).use('api.openai.com', answers.send, 'r1');
    expect(answers.seen).toEqual([sent(chatgpt('old', 3600))]);
    expect(world.paid).toEqual(['login:r1']);
  });

  test('renews a login that expires within five minutes before it is sent, and redacts every token', async () => {
    const world = fake([login(60)]);
    const renewing = renewal([Promise.resolve(ok(fresh))]);
    const store = rotatingStore({ ...world.ports, renew: renewing.renew });
    const answers = upstream();
    await store.use('api.openai.com', answers.send, 'r1');
    expect([renewing.calls, answers.seen]).toEqual([['login:old-refresh'], [sent(fresh)]]);
    const secrets = new Set(store.secrets());
    const tokens = [...loginSecrets(chatgpt('old', 60)), ...loginSecrets(fresh)];
    expect(tokens.filter((value) => !secrets.has(value))).toEqual([]);
  });

  test('a 401 renews the login and sends once more with the new access token', async () => {
    const world = fake([login(), key()]);
    const renewing = renewal([Promise.resolve(ok(fresh))]);
    const old = chatgpt('old', 3600);
    const answers = upstream({ [old.accessToken]: 401 });
    const result = await rotatingStore({ ...world.ports, renew: renewing.renew }).use(
      'api.openai.com',
      answers.send,
      'r1',
    );
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(answers.seen).toEqual([sent(old), sent(fresh)]);
    expect([renewing.calls.length, world.rows[0]?.state]).toEqual([1, 'active']);
  });

  test('a 401 after the renewal marks the login broken and falls through to the API key', async () => {
    const world = fake([login(), key()]);
    const renewing = renewal([Promise.resolve(ok(fresh))]);
    const old = chatgpt('old', 3600);
    const answers = upstream({ [old.accessToken]: 401, [fresh.accessToken]: 401 });
    await rotatingStore({ ...world.ports, renew: renewing.renew }).use(
      'api.openai.com',
      answers.send,
      'r1',
    );
    expect(answers.seen).toEqual([sent(old), sent(fresh), 'own-key/api_key']);
    expect(world.rows.map((row) => row.state)).toEqual(['broken', 'active']);
  });

  test('a refused renewal marks the login broken and the API key answers', async () => {
    const world = fake([login(60), key()]);
    const refused = problem(errors, 'error_credential_refused', {
      provider: 'openai',
      status: 400,
    });
    const renewing = renewal([Promise.resolve(err(refused))]);
    const answers = upstream();
    const result = await rotatingStore({ ...world.ports, renew: renewing.renew }).use(
      'api.openai.com',
      answers.send,
      'r1',
    );
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect([answers.seen, world.rows[0]?.state]).toEqual([['own-key/api_key'], 'broken']);
  });

  test('a renewal that cannot reach OpenAI skips the login without marking it, and fails when nothing is left', async () => {
    const away = problem(errors, 'error_upstream_unreachable', { host: 'auth.openai.com' });
    const world = fake([login(60), key()]);
    const answers = upstream();
    await rotatingStore({ ...world.ports, renew: () => Promise.resolve(err(away)) }).use(
      'api.openai.com',
      answers.send,
      'r1',
    );
    expect([answers.seen, world.rows[0]?.state]).toEqual([['own-key/api_key'], 'active']);
    const alone = fake([login(60)], []);
    const result = await rotatingStore({
      ...alone.ports,
      renew: () => Promise.resolve(err(away)),
    }).use('api.openai.com', upstream().send, 'r2');
    expect(result).toMatchObject({ ok: false, error: { code: 'error_upstream_unreachable' } });
  });

  test('requests that need the same renewal at once share one, and it is forgotten once done', async () => {
    const world = fake([login(60)]);
    const gate = Promise.withResolvers<void>();
    const renewing = renewal([gate.promise.then(() => ok(fresh))]);
    const store = rotatingStore({ ...world.ports, renew: renewing.renew });
    const answers = upstream();
    const both = Promise.all([
      store.use('api.openai.com', answers.send, 'r1'),
      store.use('api.openai.com', answers.send, 'r2'),
    ]);
    await Bun.sleep(0);
    expect(world.ports.renewals.size).toBe(1);
    gate.resolve();
    await both;
    expect([renewing.calls.length, answers.seen, world.ports.renewals.size]).toEqual([
      1,
      [sent(fresh), sent(fresh)],
      0,
    ]);
  });
});

describe('the proxy with a rotating store', () => {
  test('sends the own subscription token as a bearer with the Claude Code system line, rotates to the key key on a 429, and records its payer under the request key', async () => {
    const world = fake([own(), key()]);
    const session: ProxySession = {
      sessionId: 's1',
      model: 'claude-sonnet-5-5',
      ended: false,
      sessionCapMicroUsd: null,
      runCapMicroUsd: null,
    };
    const sent: Headers[] = [];
    const bodies: unknown[] = [];
    const recorded: string[] = [];
    const handle = proxyHandler({
      routes: [{ prefix: '/anthropic', host, vendor: 'anthropic', usage: streamFold }],
      sessionOf: (token) => (token === 'token' ? session : undefined),
      spendOf: () => Promise.resolve({ session: 0, run: 0 }),
      credentials: credentialStore(() => Promise.resolve(ok('unused'))),
      credentialsOf: () => rotatingStore(world.ports),
      upstream: (_url, init) => {
        sent.push(new Headers(init.headers));
        bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : null);
        return Promise.resolve(new Response('{}', { status: sent.length === 1 ? 429 : 200 }));
      },
      priced: () => true,
      record: (_session, requestKey) => {
        recorded.push(requestKey);
        return Promise.resolve();
      },
      lost: () => undefined,
      bodyLimit: 1_048_576,
    });
    const reply = await handle(
      new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': 'token', 'anthropic-beta': 'claude-code-20250219' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 1 }),
      }),
    );
    await reply.text();
    expect(
      sent.map((headers) => [
        headers.get('authorization'),
        headers.get('x-api-key'),
        headers.get('anthropic-beta'),
      ]),
    ).toEqual([
      ['Bearer own-token', null, 'claude-code-20250219,oauth-2025-04-20'],
      [null, 'own-key', 'claude-code-20250219'],
    ]);
    expect(bodies).toEqual([
      {
        model: 'claude-sonnet-5-5',
        max_tokens: 1,
        system: [
          { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
        ],
      },
      { model: 'claude-sonnet-5-5', max_tokens: 1 },
    ]);
    expect([reply.status, world.paid]).toEqual([200, recorded.map((key) => `key:${key}`)]);
  });
});

describe('limitedUntil', () => {
  const at = (headers: Record<string, string>) =>
    limitedUntil(new Headers(headers), now).getTime() - now;

  test('reads each reset header the providers send', () => {
    expect([
      at({ 'retry-after': '12' }),
      at({ 'retry-after': new Date(now + 90_000).toUTCString() }),
      at({ 'anthropic-ratelimit-unified-reset': String(now / 1000 + 3600) }),
      at({ 'anthropic-ratelimit-tokens-reset': new Date(now + 5000).toISOString() }),
      at({ 'x-ratelimit-reset-requests': '6m0s' }),
      at({ 'x-ratelimit-reset-tokens': '1.5s' }),
    ]).toEqual([12_000, 90_000, 3_600_000, 5000, 360_000, 1500]);
  });

  test('rests a minute without a usable header, and at most a week', () => {
    expect([
      at({}),
      at({ 'retry-after': 'soon' }),
      at({ 'x-ratelimit-reset-requests': '6 minutes' }),
      at({ 'retry-after': '99999999' }),
    ]).toEqual([defaultRest, defaultRest, defaultRest, 604_800_000]);
  });
});
