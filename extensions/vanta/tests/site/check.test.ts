import { describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { httpsFailure, oldTlsAnswer, siteChecker, type Resolver } from '../../src/site/check';

const signal = new AbortController().signal;

const websites = ['example.com', 'intranet.example.com'];

/**
 * A fake resolver that answers the same for every host, and the hosts it was asked about.
 * @param answer What it answers.
 * @returns The resolver and the hosts.
 */
function resolverOf(answer: Result<readonly string[], string>) {
  const hosts: string[] = [];
  const resolve: Resolver = async (host) => {
    hosts.push(host);
    return answer;
  };
  return { resolve, hosts };
}

describe('siteChecker', () => {
  test.each(['10.0.0.1', 'localhost', 'example.com:8443', 'example.com/admin'])(
    'checks nothing, and resolves nothing, for %p',
    async (name) => {
      const { resolve, hosts } = resolverOf(ok(['203.0.113.10']));
      expect(await siteChecker(websites, resolve)(name, signal)).toBeUndefined();
      expect(hosts).toEqual([]);
    },
  );

  test.each([[['10.0.0.7']], [['203.0.113.10', '127.0.0.1']], [['169.254.169.254']]])(
    'does not connect to a name that resolves to a local address: %p',
    async (addresses) => {
      const { resolve, hosts } = resolverOf(ok(addresses));
      const checked = await siteChecker(websites, resolve)('Intranet.Example.com', signal);
      expect(hosts).toEqual(['intranet.example.com']);
      expect(checked).toEqual({
        host: 'intranet.example.com',
        text: 'Not checked: the name resolves to a private, loopback or link-local address.',
      });
    },
  );

  test('checks nothing, and resolves nothing, when the mount lists no website', async () => {
    const { resolve, hosts } = resolverOf(ok(['203.0.113.10']));
    expect(await siteChecker([], resolve)('example.com', signal)).toBeUndefined();
    expect(hosts).toEqual([]);
  });

  test('refuses a host the mount does not list, without resolving it', async () => {
    const { resolve, hosts } = resolverOf(ok(['203.0.113.10']));
    const checked = await siteChecker(['Example.com'], resolve)('shop.example.org', signal);
    expect(checked).toEqual({
      host: 'shop.example.org',
      text: "Not checked: shop.example.org is not in this mount's websites.",
    });
    const nested = await siteChecker(['example.com'], resolve)('api.example.com', signal);
    expect(nested?.text).toBe("Not checked: api.example.com is not in this mount's websites.");
    expect(hosts).toEqual([]);
  });

  test('checks a listed website and its www. name', async () => {
    const { resolve, hosts } = resolverOf(ok(['10.0.0.7']));
    await siteChecker(['example.com'], resolve)('example.com', signal);
    await siteChecker(['example.com'], resolve)('WWW.example.com', signal);
    expect(hosts).toEqual(['example.com', 'www.example.com']);
  });

  test('says so when the name does not resolve, or has no IPv4 address', async () => {
    const failed = await siteChecker(websites, resolverOf(err('ENOTFOUND')).resolve)(
      'example.com',
      signal,
    );
    expect(failed?.text).toBe('Not checked: the name did not resolve (ENOTFOUND).');
    const none = await siteChecker(websites, resolverOf(ok([])).resolve)('example.com', signal);
    expect(none?.text).toBe('Not checked: the name has no IPv4 address.');
  });
});

describe('oldTlsAnswer', () => {
  test.each([
    ['ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', 'refused by the site'],
    ['ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE', 'refused by the site'],
    ['ERR_SSL_UNSUPPORTED_PROTOCOL', 'refused by the site'],
    ['ECONNRESET', 'refused by the site'],
    ['ERR_SSL_INVALID_COMMAND', 'not tested'],
    ['ERR_SSL_NO_PROTOCOLS_AVAILABLE', 'not tested'],
    ['ECONNREFUSED', 'not tested'],
    ['timed out', 'not tested'],
  ])('takes %p as %p', (code, answer) => {
    expect(oldTlsAnswer(err(code))).toBe(`${answer} (${code})`);
  });

  test('says the site accepted an old protocol when the handshake ends', () => {
    expect(oldTlsAnswer(ok('TLSv1.1'))).toBe('accepted (TLSv1.1)');
  });

  test('says the site accepted an old protocol when only its certificate failed, since that comes after the protocol was agreed', () => {
    expect(oldTlsAnswer(err('CERT_HAS_EXPIRED'))).toBe(
      'accepted, though the certificate does not verify (CERT_HAS_EXPIRED)',
    );
  });
});

describe('httpsFailure', () => {
  test.each([
    ['CERT_HAS_EXPIRED'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT'],
    ['SELF_SIGNED_CERT_IN_CHAIN'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
    ['ERR_TLS_CERT_ALTNAME_INVALID'],
  ])('names %p as a certificate that does not verify', (code) => {
    expect(httpsFailure(code)).toBe(
      `https on port 443: the certificate chain does not verify (${code}).`,
    );
  });

  test.each([['ECONNREFUSED'], ['ETIMEDOUT'], ['timed out']])(
    'names %p as a connection that failed',
    (code) => {
      expect(httpsFailure(code)).toBe(`https on port 443: could not connect: ${code}.`);
    },
  );
});
