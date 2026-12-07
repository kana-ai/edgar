import { FetchRefused, type Fetcher } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { listed, probed } from '../../src/dependencies/registries';
import { recorded } from '../fixtures/registries';

/** A signal no test fires. */
const signal = new AbortController().signal;

/**
 * Builds a fake registry fetcher that answers each call with a fresh response from the next answer, and records the addresses asked.
 * @param answers Each answer: a body with its status, or what the fetcher throws.
 * @returns The fetcher and the addresses.
 */
function registry(
  answers: readonly ({ readonly status: number; readonly body: string } | Error)[],
) {
  const asked: string[] = [];
  const queue = [...answers];
  const fetch: Fetcher = async (url) => {
    asked.push(url);
    const next = queue.shift();
    if (next === undefined) throw new Error(`no answer left for ${url}`);
    if (next instanceof Error) throw next;
    return new Response(next.body, { status: next.status });
  };
  return { fetch, asked };
}

/**
 * Builds an answer of 200 with a recorded body.
 * @param body The body.
 * @returns The answer.
 */
function found(body: string) {
  return { status: 200, body };
}

describe('listed', () => {
  test("reads av's recorded PyPI releases, a release with only withdrawn files or none as withdrawn", async () => {
    const fake = registry([found(await recorded('pypi.json'))]);
    const listing = await listed(fake.fetch, 'python', 'av', signal);
    if (!listing.ok || !listing.value.known) throw new Error('av was not listed');
    const releases = new Map(listing.value.releases.map((release) => [release.version, release]));
    expect(releases.get('19.0.2')?.yanked).toBe(false);
    expect(releases.get('19.0.1')?.yanked).toBe(true);
    expect(releases.get('14.3.0')?.yanked).toBe(true);
    expect(fake.asked).toEqual(['https://pypi.org/pypi/av/json']);
  });

  test('reads the recorded npm, crates.io and Go module proxy listings', async () => {
    const node = await listed(
      registry([found(await recorded('npm.json'))]).fetch,
      'node',
      'is-number',
      signal,
    );
    const rust = await listed(
      registry([found(await recorded('crates.txt'))]).fetch,
      'rust',
      'cfg-if',
      signal,
    );
    const go = await listed(
      registry([found(await recorded('go.txt'))]).fetch,
      'go',
      'github.com/BurntSushi/toml',
      signal,
    );
    for (const [listing, version] of [
      [node, '7.0.0'],
      [rust, '1.0.0'],
      [go, 'v1.4.0'],
    ] as const) {
      if (!listing.ok || !listing.value.known) throw new Error(`${version} was not listed`);
      expect(listing.value.releases.map((release) => release.version)).toContain(version);
    }
  });

  test('asks each registry at its own address: a scoped npm name, a crate by its index folder, a Go path with its capitals escaped', async () => {
    const fake = registry([404, 404, 404, 404, 404].map((status) => ({ status, body: '' })));
    await listed(fake.fetch, 'node', '@scope/tool', signal);
    await listed(fake.fetch, 'rust', 'cfg-if', signal);
    await listed(fake.fetch, 'rust', 'syn', signal);
    await listed(fake.fetch, 'rust', 'cc', signal);
    await listed(fake.fetch, 'go', 'github.com/BurntSushi/toml', signal);
    expect(fake.asked).toEqual([
      'https://registry.npmjs.org/%40scope%2Ftool',
      'https://index.crates.io/cf/g-/cfg-if',
      'https://index.crates.io/3/s/syn',
      'https://index.crates.io/2/cc',
      'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/list',
    ]);
  });

  test('knows no package for 404 and 410, so a private package is never judged', async () => {
    for (const status of [404, 410]) {
      const listing = await listed(
        registry([{ status, body: 'not found' }]).fetch,
        'go',
        'example.com/private',
        signal,
      );
      expect(listing).toEqual({ ok: true, value: { known: false } });
    }
  });

  test('maps a rate limit and an outage to temporary failures, so the step asks again', async () => {
    const cases = [
      [429, 'error_registry_rate_limited', 'rate_limited'],
      [503, 'error_registry_unavailable', 'unavailable'],
      [504, 'error_registry_unavailable', 'unavailable'],
    ] as const;
    for (const [status, code, kind] of cases) {
      const listing = await listed(registry([{ status, body: '' }]).fetch, 'python', 'av', signal);
      if (listing.ok) throw new Error(`${status} was taken as a listing`);
      expect(listing.error).toMatchObject({
        code,
        kind,
        retry: 'temporary',
        vendorCode: String(status),
      });
    }
  });

  test('maps a network failure to a temporary failure, and a refused host to a permanent one never sent', async () => {
    const lost = await listed(
      registry([new Error('socket closed')]).fetch,
      'node',
      'is-number',
      signal,
    );
    if (lost.ok) throw new Error('a lost call was taken as a listing');
    expect(lost.error).toMatchObject({ code: 'error_registry_unavailable', retry: 'temporary' });
    const refused = await listed(
      registry([new FetchRefused('not declared')]).fetch,
      'node',
      'is-number',
      signal,
    );
    if (refused.ok) throw new Error('a refused call was taken as a listing');
    expect(refused.error).toMatchObject({
      code: 'error_registry_fetch_refused',
      retry: 'permanent',
      progress: 'not_sent',
    });
  });

  test('maps any other status and a body it cannot read to permanent failures', async () => {
    const denied = await listed(
      registry([{ status: 403, body: '' }]).fetch,
      'rust',
      'cfg-if',
      signal,
    );
    if (denied.ok) throw new Error('403 was taken as a listing');
    expect(denied.error).toMatchObject({
      code: 'error_registry_unexpected',
      retry: 'permanent',
      vendorCode: '403',
    });
    const garbled = await listed(registry([found('<html>')]).fetch, 'python', 'av', signal);
    if (garbled.ok) throw new Error('a garbled body was taken as a listing');
    expect(garbled.error).toMatchObject({
      code: 'error_registry_bad_answer',
      retry: 'permanent',
      progress: 'bad_answer',
    });
  });
});

describe('probed', () => {
  test("confirms a Go pseudo-version from the proxy's recorded facts about its commit, and denies one the proxy does not know", async () => {
    const pseudo = 'v0.0.0-20161208181325-20d25e280405';
    const fake = registry([
      found(await recorded('pseudo.json')),
      { status: 404, body: 'unknown revision' },
    ]);
    expect(await probed(fake.fetch, 'go', 'gopkg.in/check.v1', pseudo, signal)).toEqual({
      ok: true,
      value: true,
    });
    const other = 'v0.0.0-20161208181325-ffffffffffff';
    expect(await probed(fake.fetch, 'go', 'gopkg.in/check.v1', other, signal)).toEqual({
      ok: true,
      value: false,
    });
    expect(fake.asked[0]).toBe(`https://proxy.golang.org/gopkg.in/check.v1/@v/${pseudo}.info`);
  });

  test('has no question for a tagged Go version or another ecosystem', async () => {
    const fake = registry([]);
    expect(await probed(fake.fetch, 'go', 'gopkg.in/check.v1', 'v1.0.0', signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await probed(fake.fetch, 'python', 'av', '>19.0.2', signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(fake.asked).toEqual([]);
  });
});
