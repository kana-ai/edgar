import { describe, expect, test } from 'bun:test';
import { redactor } from '../../src/transcript/redact';

const credential = 'sentinel-credential-7f3a9c';
const token = 'session-token-Qw8zN2';
const redact = redactor([credential, token, '']);

describe('redactor', () => {
  test('redacts a bare EDGAR access token in text, and not a longer word that only starts like one', () => {
    const pat = `edgar_pat_${'J'.repeat(21)}-${'j'.repeat(21)}`;
    expect([redact(`token:${pat}.`), redact(`edgar_pat_${'J'.repeat(50)}`)]).toEqual([
      'token:[redacted].',
      `edgar_pat_${'J'.repeat(50)}`,
    ]);
  });

  test('redacts store values and the session token in text', () => {
    expect(redact(`key=${credential} token ${token}.`)).toBe('key=[redacted] token [redacted].');
  });

  test('redacts nested JSON, keys included, and leaves other values alone', () => {
    expect(
      redact({ a: [{ b: `x ${credential}` }], [token]: 1, n: 2, ok: true, none: null }),
    ).toEqual({
      a: [{ b: 'x [redacted]' }],
      '[redacted]': 1,
      n: 2,
      ok: true,
      none: null,
    });
  });

  test('redacts a cause chain', () => {
    const error = new Error(`outer ${token}`, {
      cause: new Error(`inner ${credential}`, { cause: { header: credential } }),
    });
    expect(redact(error)).toEqual({
      name: 'Error',
      message: 'outer [redacted]',
      cause: { name: 'Error', message: 'inner [redacted]', cause: { header: '[redacted]' } },
    });
  });

  test.each([
    `sk-ant-api03-${'A'.repeat(40)}`,
    `sk-proj-${'B'.repeat(40)}`,
    `sk-svcacct-${'B'.repeat(40)}`,
    `sk-${'b1'.repeat(24)}`,
    `ghp_${'C'.repeat(36)}`,
    `gho_${'C'.repeat(36)}`,
    `ghs_${'C'.repeat(36)}`,
    `github_pat_${'D'.repeat(22)}_${'d'.repeat(59)}`,
    `lin_api_${'E'.repeat(40)}`,
    'xoxb-1234567890-abcdef',
    'xoxp-1234567890-abcdef',
    'xoxa-1234567890-abcdef',
    'xoxs-1234567890-abcdef',
    'xapp-1-A0123456-7890-abcdef',
    `AKIA${'ABCD2345'.repeat(2)}`,
    `ASIA${'ABCD2345'.repeat(2)}`,
    `AIza${'F'.repeat(35)}`,
    `sk_live_${'G'.repeat(24)}`,
    `rk_live_${'G'.repeat(24)}`,
    `npm_${'H'.repeat(36)}`,
    `edgar_pat_${'J'.repeat(21)}_${'j'.repeat(21)}`,
    'Bearer abcdefghijklmnopqrstuvwxyz',
  ])('redacts the known key shape %s', (key) => {
    expect(JSON.stringify(redact({ text: `use ${key} now` }))).toBe(
      '{"text":"use [redacted] now"}',
    );
  });

  test.each([
    'the task-runner finished',
    'commit 4f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39',
    'sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'sk-short and lin_api and AKIA and npm_ and xoxb-',
    'AKIAABCDEFGHIJKLMNOPQRST',
    '"private_key": "short"',
  ])('leaves an ordinary text alone: %s', (text) => {
    expect(redact(text)).toBe(text);
  });

  test('redacts a whole private key block across lines', () => {
    const block = `-----BEGIN RSA ${'PRIVATE'} KEY-----\nMIIEow${'Ab'.repeat(30)}\nQ2+/x=\n-----END RSA ${'PRIVATE'} KEY-----`;
    expect(redact(`before\n${block}\nafter`)).toBe('before\n[redacted]\nafter');
  });

  test('redacts the base64 after a private key header that was cut before its end', () => {
    const cut = `-----BEGIN ${'PRIVATE'} KEY-----\nMIIEvg${'Cd'.repeat(30)}\n+/=`;
    expect(redact(`${cut}`)).toBe('[redacted]');
  });

  test("redacts a service account's private_key value inside JSON text, and keeps the JSON valid", () => {
    const value = `MIIEvQ${'Ef'.repeat(30)}\\n`;
    const text = `${JSON.stringify({ type: 'service_account' }).slice(0, -1)},"private_key": "${value}"}`;
    expect(JSON.parse(String(redact(text)))).toEqual({
      type: 'service_account',
      private_key: '[redacted]',
    });
  });

  test.each([
    [
      'postgres://edgar:hunter2@db.example.com:5432/edgar',
      'postgres://edgar:[redacted]@db.example.com:5432/edgar',
    ],
    ['https://bot:p%40ss@example.com/x', 'https://bot:[redacted]@example.com/x'],
    ['redis://:only-a-password@cache.example.com', 'redis://:[redacted]@cache.example.com'],
  ])("redacts the password of a URL's user part: %s", (text, expected) => {
    expect(redact(`at ${text} now`)).toBe(`at ${expected} now`);
  });

  test.each([
    'https://example.com:8443/path@v2',
    'https://user@example.com/x',
    'time 12:30 at noon@home',
  ])('leaves a URL with no password alone: %s', (text) => {
    expect(redact(text)).toBe(text);
  });

  test('ends a cycle instead of looping', () => {
    const looping: { self?: unknown } = {};
    looping.self = looping;
    expect(redact(looping)).toEqual({ self: '[cycle]' });
  });
});
