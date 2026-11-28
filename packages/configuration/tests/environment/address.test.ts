import { describe, expect, test } from 'bun:test';
import { EdgarAddress } from '../../src/environment/address';

describe('EdgarAddress', () => {
  test('accepts https anywhere, and http only on a loopback host', () => {
    const accepted = [
      'https://edgar.example.com',
      'http://127.0.0.1:4100',
      'http://[::1]:4100',
      'http://localhost:4100',
    ];
    expect(accepted.map((value) => EdgarAddress.safeParse(value).success)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  test('refuses http on any other host, and a value that is not a URL', () => {
    const refused = [
      'http://edgar.example.com',
      'http://10.0.0.5:4100',
      'ftp://localhost',
      'edgar',
    ];
    expect(refused.map((value) => EdgarAddress.safeParse(value).success)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
