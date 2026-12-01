import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { secretManager } from '../../src/store/reader';
import { fakeToken, fixture, granted, replay, serviceAccount } from '../fixtures/replay';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');
const name = 'projects/acme-edgar/secrets/edgar-probe';
const value = 'fake-value-never-in-a-failure';

/**
 * Builds the store over a fake fetcher that first grants a token, with a generated key.
 * @param answers The responses after the token exchange, in order.
 * @returns The store and what the fetcher received.
 */
async function storeOf(answers: readonly (Response | Error)[]) {
  const fake = replay([granted(), ...answers]);
  const credentials = new Secret(await serviceAccount());
  return { store: secretManager({ fetch: fake.fetch, credentials, now: () => now }), fake };
}

/**
 * Builds Secret Manager's answer to an access of a version, with the payload as base64 of the given bytes.
 * @param bytes The payload, as text or bytes.
 * @returns The response.
 */
function accessed(bytes: string | Uint8Array): Response {
  return Response.json({
    name: `projects/123456789012/secrets/edgar-probe/versions/3`,
    payload: { data: Buffer.from(bytes).toString('base64'), dataCrc32c: '1' },
  });
}

/**
 * Decodes the claims of the assertion in a token request.
 * @param body The form body sent.
 * @returns The claims.
 */
function claimsOf(body: string | undefined): unknown {
  const assertion = new URLSearchParams(body ?? '').get('assertion') ?? '';
  return JSON.parse(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8'));
}

describe('secretManager', () => {
  test('reads the latest version with a cloud-platform token and drops one line ending', async () => {
    const { store, fake } = await storeOf([accessed(`${value}\n`)]);
    const read = await store.read(name, signal);
    expect(store.provider).toBe('google-cloud-secret-manager');
    expect(read.ok && read.value.reveal()).toBe(value);
    expect(claimsOf(fake.sent[0]?.body)).toMatchObject({
      scope: 'https://www.googleapis.com/auth/cloud-platform',
    });
    expect(fake.sent[1]).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      url: `https://secretmanager.googleapis.com/v1/${name}/versions/latest:access`,
    });
    expect(fake.sent[1]?.headers.get('authorization')).toBe(`Bearer ${fakeToken}`);
    expect(JSON.stringify(read)).not.toContain(value);
  });

  test.each([
    [`${name}/versions/7`, `${name}/versions/7:access`],
    [`${name}/versions/latest`, `${name}/versions/latest:access`],
    [
      'projects/123456789012/secrets/GITHUB_token-2',
      'projects/123456789012/secrets/GITHUB_token-2/versions/latest:access',
    ],
  ])('reads %s at %s', async (asked, path) => {
    const { store, fake } = await storeOf([accessed(value)]);
    expect((await store.read(asked, signal)).ok).toBe(true);
    expect(fake.sent[1]?.url).toBe(`https://secretmanager.googleapis.com/v1/${path}`);
  });

  test('drops only one line ending, with its carriage return', async () => {
    const { store } = await storeOf([accessed(`${value}\n\r\n`)]);
    const read = await store.read(name, signal);
    expect(read.ok && read.value.reveal()).toBe(`${value}\n`);
  });

  test.each([
    ['an empty name', ''],
    ['a bare secret id', 'edgar-probe'],
    ['a name with a trailing slash', `${name}/`],
    ['a version of zero', `${name}/versions/0`],
    ['a version that is a word', `${name}/versions/newest`],
    ['an extra segment', `${name}/versions/1/extra`],
    ['a path walk', 'projects/acme-edgar/secrets/../secrets/edgar-probe'],
    ['a query', `${name}?alt=media`],
    ['a regional secret', 'projects/acme-edgar/locations/us-east1/secrets/edgar-probe'],
    ['a project id with capitals', 'projects/Acme-Edgar/secrets/edgar-probe'],
    ['a secret id over 255 characters', `projects/acme-edgar/secrets/${'a'.repeat(256)}`],
    ['a trailing line ending', `${name}\n`],
  ])('refuses %s as invalid without any call', async (_case, asked) => {
    const fake = replay([]);
    const store = secretManager({
      fetch: fake.fetch,
      credentials: new Secret('unused'),
      now: () => now,
    });
    const read = await store.read(asked, signal);
    expect(read).toMatchObject({
      ok: false,
      error: {
        code: 'error_google_secret_name_invalid',
        kind: 'invalid',
        retry: 'permanent',
        progress: 'not_sent',
      },
    });
    expect(fake.sent).toHaveLength(0);
  });

  test.each([
    ['an empty value', accessed('')],
    ['only a line ending', accessed('\n')],
    [
      'an empty payload, whose data Google leaves out',
      Response.json({ name: 'projects/123456789012/secrets/edgar-probe/versions/3', payload: {} }),
    ],
  ])('answers %s as not found, as every secret store does', async (_case, answer) => {
    const { store } = await storeOf([answer]);
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_not_found', kind: 'not_found', retry: 'permanent' },
    });
  });

  test.each([
    ['a value over 64 KiB', 'a'.repeat(65_537)],
    ['a value that is not UTF-8', new Uint8Array([0xff, 0xfe, 0x41])],
  ])('refuses %s as invalid', async (_case, payload) => {
    const { store } = await storeOf([accessed(payload)]);
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_value_invalid', kind: 'invalid', retry: 'permanent' },
    });
  });

  test('reads a value of exactly 64 KiB', async () => {
    const { store } = await storeOf([accessed('a'.repeat(65_536))]);
    const read = await store.read(name, signal);
    expect(read.ok && read.value.reveal().length).toBe(65_536);
  });

  test('refuses a body the budget cuts as a value over 64 KiB', async () => {
    const { store } = await storeOf([accessed('a'.repeat(200_000))]);
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_value_invalid', kind: 'invalid' },
    });
  });

  test.each([
    ['without a payload', { name }],
    ['with data that is not base64', { name, payload: { data: 'not base64!' } }],
  ])('maps a body %s to a bad answer', async (_case, body) => {
    const { store } = await storeOf([Response.json(body)]);
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_bad_answer', retry: 'permanent' },
    });
  });

  test('maps a missing secret to not found, permanent', async () => {
    const { store, fake } = await storeOf([await fixture('errors/missing')]);
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { kind: 'not_found', retry: 'permanent', progress: 'refused', target: name },
    });
    expect(fake.sent).toHaveLength(2);
  });

  test('asks Google for a new token on each read', async () => {
    const fake = replay([granted(), accessed(value), granted(), accessed(value)]);
    const credentials = new Secret(await serviceAccount());
    const store = secretManager({ fetch: fake.fetch, credentials, now: () => now });
    expect((await store.read(name, signal)).ok).toBe(true);
    expect((await store.read(name, signal)).ok).toBe(true);
    expect(fake.sent.map((sent) => new URL(sent.url).hostname)).toEqual([
      'oauth2.googleapis.com',
      'secretmanager.googleapis.com',
      'oauth2.googleapis.com',
      'secretmanager.googleapis.com',
    ]);
  });

  test('passes a refused token exchange through and reads nothing', async () => {
    const fake = replay([Response.json({ error: 'invalid_grant' }, { status: 400 })]);
    const credentials = new Secret(await serviceAccount());
    const store = secretManager({ fetch: fake.fetch, credentials, now: () => now });
    expect(await store.read(name, signal)).toMatchObject({
      ok: false,
      error: { kind: 'unauthenticated', retry: 'permanent' },
    });
    expect(fake.sent).toHaveLength(1);
  });

  test('never puts the value, the token or the key in any failure', async () => {
    const answers = [
      () => accessed(value.repeat(3000)),
      () => Response.json({ payload: { data: value } }),
      () => new Response(value, { status: 403 }),
      () => new Response(value, { status: 500 }),
      () => new Response(value),
      () => new TypeError(value),
    ];
    for (const answer of answers) {
      const { store } = await storeOf([answer()]);
      const read = await store.read(name, signal);
      expect(read.ok).toBe(false);
      const json = JSON.stringify(read);
      expect(json).not.toContain(value);
      expect(json).not.toContain(fakeToken);
      expect(json).not.toContain('PRIVATE KEY');
    }
  });
});
