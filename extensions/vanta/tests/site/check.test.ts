import { describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { oldTlsAnswer, siteChecker, type Resolver } from '../../src/site/check';

const signal = new AbortController().signal;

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
      expect(await siteChecker(resolve)(name, signal)).toBeUndefined();
      expect(hosts).toEqual([]);
    },
  );

  test.each([[['10.0.0.7']], [['203.0.113.10', '127.0.0.1']], [['169.254.169.254']]])(
    'does not connect to a name that resolves to a local address: %p',
    async (addresses) => {
      const { resolve, hosts } = resolverOf(ok(addresses));
      const checked = await siteChecker(resolve)('Intranet.Example.com', signal);
      expect(hosts).toEqual(['intranet.example.com']);
      expect(checked).toEqual({
        host: 'intranet.example.com',
        text: 'Not checked: the name resolves to a private, loopback or link-local address.',
      });
    },
  );

  test('says so when the name does not resolve, or has no IPv4 address', async () => {
    const failed = await siteChecker(resolverOf(err('ENOTFOUND')).resolve)('example.com', signal);
    expect(failed?.text).toBe('Not checked: the name did not resolve (ENOTFOUND).');
    const none = await siteChecker(resolverOf(ok([])).resolve)('example.com', signal);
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
});
