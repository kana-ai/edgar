import { describe, expect, test } from 'bun:test';
import { publicAddress, siteHost } from '../../src/site/name';

describe('siteHost', () => {
  test.each([
    ['example.com', 'example.com'],
    [' WWW.Example.com. ', 'www.example.com'],
    ['shop.xn--p1ai', 'shop.xn--p1ai'],
  ])('reads %p as the host %p', (name, host) => {
    expect(siteHost(name)).toBe(host);
  });

  test.each([
    '10.0.0.1',
    '203.0.113.10',
    '[::1]',
    '::1',
    'localhost',
    'app.localhost',
    'example',
    'example.com:8443',
    'example.com/admin',
    'https://example.com',
    'user@example.com',
    '-bad.example.com',
    '',
  ])('refuses %p, which is not a plain DNS name', (name) => {
    expect(siteHost(name)).toBeUndefined();
  });
});

describe('publicAddress', () => {
  test.each(['203.0.113.10', '8.8.8.8', '172.32.0.1', '100.128.0.1'])(
    'takes %p as public',
    (address) => {
      expect(publicAddress(address)).toBe(true);
    },
  );

  test.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '256.1.1.1',
    '1.2.3',
    'fd00::1',
  ])('refuses %p, which is local or not an IPv4 address', (address) => {
    expect(publicAddress(address)).toBe(false);
  });
});
