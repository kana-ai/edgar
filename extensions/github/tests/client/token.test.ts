import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, verify } from 'node:crypto';
import {
  inBackground,
  ok,
  Secret,
  type LogFields,
  type MountContext,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { rest } from '../../src/client/rest';
import {
  accountPath,
  appCredential,
  credentialOf,
  fixedCredential,
  githubVariables,
  signedJwt,
} from '../../src/client/token';
import { github } from '../../src/index';
import { answer, replay } from '../fixtures/replay';

const pair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const app = { appId: '123456', installationId: '42', privateKey: new Secret(pair.privateKey) };
const start = Date.parse('2026-11-28T10:00:00.000Z');
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';

/**
 * Builds GitHub's answer to an installation token request, as its documentation shows it.
 * @param token The token.
 * @param minutes How many minutes after the start it expires.
 * @returns The answer.
 */
function issued(token: string, minutes: number): Response {
  return answer(201, {
    token,
    expires_at: new Date(start + minutes * 60_000).toISOString().replace('.000', ''),
    permissions: { contents: 'write', issues: 'write', pull_requests: 'write' },
    repository_selection: 'selected',
  });
}

/**
 * Decodes one base64url JWT part.
 * @param part The part.
 * @returns Its JSON.
 */
function decoded(part: string | undefined): unknown {
  return JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8'));
}

/**
 * Builds an App credential on a fake fetcher and a clock the test moves.
 * @param answers The fetcher's answers.
 * @returns The credential, what was sent, and a way to move the clock.
 */
function appWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  let clock = start;
  const credential = appCredential(app, fake.fetch, () => clock);
  return {
    credential,
    fetch: fake.fetch,
    sent: fake.sent,
    move: (minutes: number) => {
      clock += minutes * 60_000;
    },
  };
}

/**
 * Reads the token value of a credential result, or the error code.
 * @param result The result.
 * @returns The token, or the code.
 */
function valueOf(result: Result<Secret, ProviderError>): string {
  return result.ok ? result.value.reveal() : result.error.code;
}

describe('the granted permissions', () => {
  test("reads the installation's grants from its token answer, once", async () => {
    const world = appWith([
      answer(201, {
        token: 'ghs_kept',
        expires_at: new Date(start + 60 * 60_000).toISOString().replace('.000', ''),
        permissions: { actions: 'read', checks: 'read', contents: 'write' },
      }),
    ]);
    const grants = world.credential.grants;
    expect(grants).toBeDefined();
    const read = await Promise.all([grants?.(), grants?.()]);
    const listed = ok({ actions: 'read', checks: 'read', contents: 'write' });
    expect([read, world.sent.length]).toEqual([[listed, listed], 1]);
  });

  test('a token lists no grants', () => {
    expect(fixedCredential(new Secret('ghp_x')).grants).toBeUndefined();
  });
});

describe('signedJwt', () => {
  test('signs an RS256 JWT issued a minute ago, expiring in nine minutes, for the App id', () => {
    const jwt = signedJwt(app, start + 999);
    const parts = jwt.ok ? jwt.value.reveal().split('.') : [];
    const seconds = start / 1000;
    expect(parts).toHaveLength(3);
    expect(decoded(parts[0])).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(decoded(parts[1])).toEqual({ iat: seconds - 60, exp: seconds + 540, iss: 123456 });
    const signature = Buffer.from(parts[2] ?? '', 'base64url');
    const unsigned = Buffer.from(`${parts[0]}.${parts[1]}`);
    expect(verify('sha256', unsigned, pair.publicKey, signature)).toBe(true);
  });

  test('refuses a key that cannot sign with error_github_app_key_invalid', () => {
    const broken = { ...app, privateKey: new Secret('not a key') };
    expect(signedJwt(broken, start)).toMatchObject({
      ok: false,
      error: { code: 'error_github_app_key_invalid' },
    });
  });
});

describe('githubVariables', () => {
  const full = {
    GITHUB_APP_ID: '123456',
    GITHUB_APP_INSTALLATION_ID: '42',
    GITHUB_APP_PRIVATE_KEY: pair.privateKey.replaceAll('\n', '\\n'),
  };

  /**
   * Lists the paths of the issues a set of variables gets.
   * @param variables The variables.
   * @returns One path per issue, empty when they parse.
   */
  function issuesOf(variables: Record<string, string | undefined>): string[] {
    const parsed = githubVariables.safeParse(variables);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join('.'));
  }

  test('accepts the token alone, or the three App variables with literal \\n in the key', () => {
    expect(issuesOf({ GITHUB_TOKEN: 'ghp_token' })).toEqual([]);
    const parsed = githubVariables.safeParse(full);
    expect(parsed.success && parsed.data.GITHUB_APP_PRIVATE_KEY?.reveal()).toBe(pair.privateKey);
  });

  test.each([
    ['nothing', {}, ['GITHUB_TOKEN']],
    [
      'the token and an App variable',
      { GITHUB_TOKEN: 'ghp_token', GITHUB_APP_ID: '1' },
      ['GITHUB_TOKEN'],
    ],
    [
      'a partial App set',
      { GITHUB_APP_ID: '1' },
      ['GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY'],
    ],
    [
      'a key that is not an RSA private key',
      { ...full, GITHUB_APP_PRIVATE_KEY: 'nope' },
      ['GITHUB_APP_PRIVATE_KEY'],
    ],
    ['an App id that is not a number', { ...full, GITHUB_APP_ID: 'my-app' }, ['GITHUB_APP_ID']],
  ])('refuses %s, naming the variable to fix', (_case, variables, paths) => {
    expect(issuesOf(variables)).toEqual(paths);
  });

  test('stops a mount with a mix of both sign-ins from loading', () => {
    const context: MountContext = {
      environment: { GITHUB_TOKEN: 'ghp_token', ...full },
      fetch: async () => new Response(null),
    };
    expect(github({ repos: ['acme/api'] }).feeder?.(context)).toMatchObject({
      ok: false,
      error: { code: 'error_extension_setup_invalid' },
    });
  });
});

describe('appCredential', () => {
  test('trades a signed JWT for an installation token once and keeps it while over five minutes are left', async () => {
    const world = appWith([issued('ghs_first', 60), issued('ghs_second', 120)]);
    expect(valueOf(await world.credential.current())).toBe('ghs_first');
    world.move(54);
    expect(valueOf(await world.credential.current())).toBe('ghs_first');
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]).toMatchObject({ url: tokenUrl, init: { method: 'POST' } });
    const bearer = world.sent[0]?.headers.get('authorization') ?? '';
    expect(bearer).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    world.move(2);
    expect(valueOf(await world.credential.current())).toBe('ghs_second');
    expect(world.sent).toHaveLength(2);
  });

  test('asks for the narrower permissions the App names, and for none when it names none', async () => {
    const narrowed = replay([issued('ghs_read', 60)]);
    const reader = appCredential(
      { ...app, permissions: { contents: 'read' } },
      narrowed.fetch,
      () => start,
    );
    const full = appWith([issued('ghs_full', 60)]);
    expect([valueOf(await reader.current()), valueOf(await full.credential.current())]).toEqual([
      'ghs_read',
      'ghs_full',
    ]);
    expect([narrowed.sent[0]?.body, full.sent[0]?.body]).toEqual([
      { permissions: { contents: 'read' } },
      undefined,
    ]);
  });

  test('shares one trade among callers that ask at the same time', async () => {
    const world = appWith([issued('ghs_shared', 60)]);
    const all = await Promise.all([1, 2, 3].map(() => world.credential.current()));
    expect(all.map(valueOf)).toEqual(['ghs_shared', 'ghs_shared', 'ghs_shared']);
    expect(world.sent).toHaveLength(1);
  });

  test('renews a refused token once, and hands a caller with an older refused token the new one', async () => {
    const world = appWith([issued('ghs_first', 60), issued('ghs_second', 60)]);
    const first = await world.credential.current();
    const refused = first.ok ? first.value : new Secret('none');
    const renew = world.credential.renew ?? fixedCredential(new Secret('none')).current;
    const renewals = await Promise.all([refused, refused].map((token) => renew(token)));
    expect(renewals.map(valueOf)).toEqual(['ghs_second', 'ghs_second']);
    expect(valueOf(await renew(refused))).toBe('ghs_second');
    expect(world.sent).toHaveLength(2);
  });

  test.each([
    [
      401,
      { message: 'A JSON web token could not be decoded' },
      'error_github_app_refused',
      'permanent',
    ],
    [
      403,
      { message: 'This installation has been suspended' },
      'error_github_installation_suspended',
      'permanent',
    ],
    [404, { message: 'Not Found' }, 'error_github_installation_missing', 'permanent'],
    [500, { message: 'Server Error' }, 'error_github_unavailable', 'temporary'],
    [502, null, 'error_github_unavailable', 'temporary'],
  ] as const)('maps a %i on the trade to %s', async (status, body, code, retry) => {
    const world = appWith([answer(status, body), issued('ghs_later', 60)]);
    expect(await world.credential.current()).toMatchObject({
      ok: false,
      error: { code, retry, operation: 'app.installation_token', target: '42' },
    });
    expect(valueOf(await world.credential.current())).toBe('ghs_later');
  });

  test('refuses a trade answer without a token as a bad answer', async () => {
    const world = appWith([answer(201, { expires_at: '2026-11-28T11:00:00Z' })]);
    expect(await world.credential.current()).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer', retry: 'permanent' },
    });
  });
});

describe('accountPath', () => {
  test("names the App's bot user, read once with the App's JWT, and /user for a token", async () => {
    const world = appWith([
      answer(401, { message: 'Bad credentials' }),
      answer(200, { slug: 'edgar-app' }),
    ]);
    expect(await accountPath(world.credential)).toMatchObject({
      ok: false,
      error: { code: 'error_github_app_refused', operation: 'app.get' },
    });
    expect(await accountPath(world.credential)).toEqual({
      ok: true,
      value: '/users/edgar-app%5Bbot%5D',
    });
    expect(await accountPath(world.credential)).toEqual({
      ok: true,
      value: '/users/edgar-app%5Bbot%5D',
    });
    expect(world.sent.map((sent) => sent.url)).toEqual([
      'https://api.github.com/app',
      'https://api.github.com/app',
    ]);
    expect(await accountPath(fixedCredential(new Secret('ghp_token')))).toEqual({
      ok: true,
      value: '/user',
    });
  });
});

describe('rest with a credential that renews', () => {
  const unauthenticated = { message: 'Bad credentials' };

  /**
   * Sends one read through an App credential on a fake fetcher.
   * @param answers The fetcher's answers, the trades included.
   * @returns The result and the tokens each API call carried.
   */
  async function read(answers: readonly Response[]) {
    const world = appWith(answers);
    const result = await rest(
      {
        fetch: world.fetch,
        token: world.credential,
        method: 'GET',
        path: '/repos/acme/api/issues',
        operation: 'issues.list',
        target: 'acme/api',
      },
      new AbortController().signal,
    );
    const calls = world.sent.filter((sent) => sent.url !== tokenUrl);
    return { result, tokens: calls.map((sent) => sent.headers.get('authorization')) };
  }

  test('renews the token once after a 401 and sends the call again', async () => {
    const { result, tokens } = await read([
      issued('ghs_first', 60),
      answer(401, unauthenticated),
      issued('ghs_second', 60),
      answer(200, []),
    ]);
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(tokens).toEqual(['Bearer ghs_first', 'Bearer ghs_second']);
  });

  test('sends the call again only once when the new token is refused too', async () => {
    const { result, tokens } = await read([
      issued('ghs_first', 60),
      answer(401, unauthenticated),
      issued('ghs_second', 60),
      answer(401, unauthenticated),
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unauthenticated' } });
    expect(tokens).toHaveLength(2);
  });

  test('never sends again with a fixed token', async () => {
    const fake = replay([answer(401, unauthenticated)]);
    const result = await rest(
      {
        fetch: fake.fetch,
        token: fixedCredential(new Secret('ghp_token')),
        method: 'GET',
        path: '/repos/acme/api/issues',
        operation: 'issues.list',
        target: 'acme/api',
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unauthenticated' } });
    expect(fake.sent).toHaveLength(1);
  });
});

describe('credentialOf', () => {
  test('builds one credential per variables object, the App when its variables are set', async () => {
    const fake = replay([issued('ghs_app', 60)]);
    const environment = {
      GITHUB_APP_ID: '123456',
      GITHUB_APP_INSTALLATION_ID: '42',
      GITHUB_APP_PRIVATE_KEY: new Secret(pair.privateKey),
    };
    const context = { environment, fetch: fake.fetch };
    expect(credentialOf(context)).toBe(credentialOf(context));
    expect(valueOf(await credentialOf(context).current())).toBe('ghs_app');
    const fixed = credentialOf({
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    });
    expect([valueOf(await fixed.current()), fixed.renew]).toEqual(['ghp_token', undefined]);
  });
  test("counts the mount's calls on its quota, and not the App's own token calls", async () => {
    const low = {
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '10',
      'x-ratelimit-reset': '1796418000',
    };
    const token = issued('ghs_app', 60);
    const fake = replay([
      new Response(token.body, { status: 201, headers: low }),
      Response.json([], { headers: low }),
    ]);
    const warned: string[] = [];
    const credential = credentialOf({
      environment: {
        GITHUB_APP_ID: '123456',
        GITHUB_APP_INSTALLATION_ID: '42',
        GITHUB_APP_PRIVATE_KEY: new Secret(pair.privateKey),
      },
      fetch: fake.fetch,
      mountId: 'github-issues',
      log: {
        info: () => undefined,
        warn: (message, fields) => {
          warned.push(`${message}: ${String(fields?.mount)} ${String(fields?.calls)}`);
        },
        error: () => undefined,
      },
    });
    const listed = await rest(
      {
        fetch: fake.fetch,
        token: credential,
        method: 'GET',
        path: '/repos/acme/api/issues',
        operation: 'issues.list',
        target: 'acme/api',
      },
      new AbortController().signal,
    );
    expect([listed.ok, warned]).toEqual([true, ['github quota low: github-issues issues.list x1']]);
  });

  test("shares one quota across an installation's mounts, so one mount's answers hold another's background calls", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 1800);
    const low = new Response('[]', {
      headers: {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '400',
        'x-ratelimit-reset': reset,
        'x-ratelimit-resource': 'core',
      },
    });
    const fake = replay([issued('ghs_app', 60), low, issued('ghs_app', 60), Response.json([])]);
    const installation = String(Date.now());
    const of = (mountId: string) =>
      credentialOf({
        environment: {
          GITHUB_APP_ID: '123456',
          GITHUB_APP_INSTALLATION_ID: installation,
          GITHUB_APP_PRIVATE_KEY: new Secret(pair.privateKey),
        },
        fetch: fake.fetch,
        mountId,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      });
    const call = (credential: ReturnType<typeof of>, signal: AbortSignal) =>
      rest(
        {
          fetch: fake.fetch,
          token: credential,
          method: 'GET',
          path: '/repos/acme/api/pulls',
          operation: 'pulls.list',
          target: 'acme/api',
        },
        signal,
      );
    const forge = of('acme-forge');
    await call(of('acme-reviews'), new AbortController().signal);
    const watch = await call(forge, inBackground(new AbortController().signal));
    const step = await call(forge, new AbortController().signal);
    expect([watch.ok ? 'sent' : watch.error.code, step.ok ? 'sent' : step.error.code]).toEqual([
      'error_github_rate_limited',
      'sent',
    ]);
  });

  test("shares one meter across a mount's capabilities, and counts no 304", async () => {
    const low = (remaining: string, status = 200) =>
      new Response(status === 304 ? null : '[]', {
        status,
        headers: {
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': remaining,
          'x-ratelimit-reset': '1796418000',
        },
      });
    const fake = replay([low('2400', 304), low('2400'), low('2390'), low('900')]);
    const warned: string[] = [];
    const log = {
      info: () => undefined,
      warn: (message: string, fields?: LogFields) => {
        warned.push(`${message}: ${String(fields?.calls)}`);
      },
      error: () => undefined,
    };
    const of = () =>
      credentialOf({
        environment: { GITHUB_TOKEN: new Secret('ghp_token') },
        fetch: fake.fetch,
        mountId: 'github-shared',
        log,
      });
    const call = async (credential: ReturnType<typeof of>, operation: string, etag?: string) =>
      rest(
        {
          fetch: fake.fetch,
          token: credential,
          method: 'GET',
          path: '/repos/acme/api/issues',
          operation,
          target: 'acme/api',
          ...(etag === undefined ? {} : { etag }),
        },
        new AbortController().signal,
      );
    const feeder = of();
    const forge = of();
    await call(feeder, 'issues.list', '"tag"');
    await call(feeder, 'issues.list');
    await call(forge, 'refs.get');
    await call(forge, 'refs.get');
    expect(warned).toEqual([
      'github quota low: issues.list x1',
      'github quota low: refs.get x2, issues.list x1',
    ]);
  });
});
