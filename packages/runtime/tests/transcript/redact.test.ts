import { describe, expect, test } from 'bun:test';
import { redactor } from '../../src/transcript/redact';

const credential = 'sentinel-credential-7f3a9c';
const token = 'session-token-Qw8zN2';
const redact = redactor([credential, token, '']);

describe('redactor', () => {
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
    'AKIAABCDEFGHIJKLMNOP',
    'ASIAABCDEFGHIJKLMNOP',
    `AIza${'F'.repeat(35)}`,
    `sk_live_${'G'.repeat(24)}`,
    `rk_live_${'G'.repeat(24)}`,
    `npm_${'H'.repeat(36)}`,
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
    const text = JSON.stringify({ type: 'service_account' }).replace(
      '}',
      `,"private_key": "${value}"}`,
    );
    expect(JSON.parse(String(redact(text)))).toEqual({
      type: 'service_account',
      private_key: '[redacted]',
    });
  });

  test('ends a cycle instead of looping', () => {
    const looping: { self?: unknown } = {};
    looping.self = looping;
    expect(redact(looping)).toEqual({ self: '[cycle]' });
  });
});
