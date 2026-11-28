import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { EdgarVariables } from '../../src/environment/variables';

describe('EdgarVariables', () => {
  test('fills the defaults when nothing is set', () => {
    expect(EdgarVariables.parse({})).toEqual({
      EDGAR_WORKSPACE: '.',
      EDGAR_HOST: '127.0.0.1',
      EDGAR_RELEASE: 'development',
    });
  });

  test('keeps the token as a secret that never prints', () => {
    const parsed = EdgarVariables.parse({
      EDGAR_URL: 'https://edgar.example.com',
      EDGAR_TOKEN: 'token-canary',
      EDGAR_PORT: '4100',
    });
    expect(parsed.EDGAR_TOKEN).toBeInstanceOf(Secret);
    expect(parsed.EDGAR_TOKEN?.reveal()).toBe('token-canary');
    expect(parsed.EDGAR_PORT).toBe(4100);
    expect(JSON.stringify(parsed)).not.toContain('token-canary');
  });

  test('names each bad variable in its issues', () => {
    const parsed = EdgarVariables.safeParse({
      EDGAR_URL: 'http://edgar.example.com',
      EDGAR_HOST: 'example.com',
      EDGAR_PORT: '70000',
      EDGAR_SOCKET: 'relative/path',
      EDGAR_TOKEN: '',
    });
    expect(parsed.error?.issues.map((issue) => issue.path[0]).toSorted()).toEqual([
      'EDGAR_HOST',
      'EDGAR_PORT',
      'EDGAR_SOCKET',
      'EDGAR_TOKEN',
      'EDGAR_URL',
    ]);
  });

  test('keeps a 32-byte base64 secret key as a secret and refuses any other length', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const parsed = EdgarVariables.parse({ EDGAR_SECRET_KEY: key });
    expect(parsed.EDGAR_SECRET_KEY?.reveal()).toBe(key);
    expect(JSON.stringify(parsed)).not.toContain(key);
    const short = EdgarVariables.safeParse({
      EDGAR_SECRET_KEY: Buffer.alloc(16, 7).toString('base64'),
    });
    expect(short.error?.issues[0]).toMatchObject({
      path: ['EDGAR_SECRET_KEY'],
      message:
        'use 32 random bytes in base64 (44 characters), such as the output of openssl rand -base64 32',
    });
  });
});
