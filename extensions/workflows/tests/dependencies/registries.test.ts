import { FetchRefused, type Fetcher, type ProviderError } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { dependencyHosts, listed, maximumBytes, probed } from '../../src/dependencies/registries';
import { recorded } from '../fixtures/registries';

/** A signal no test fires. */
const signal = new AbortController().signal;

/** Hears nothing: a test that reads what was not judged keeps its own. */
const ignored = (): void => undefined;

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
  test("reads av's recorded PyPI Simple API answer: a version whose every file is withdrawn is withdrawn, and one with a file left is not", async () => {
    const fake = registry([found(await recorded('pypi.json'))]);
    const listing = await listed(fake.fetch, 'python', 'av', signal, ignored);
    if (!listing.ok || !listing.value.known) throw new Error('av was not listed');
    const releases = new Map(listing.value.releases.map((release) => [release.version, release]));
    expect(releases.get('19.0.2')?.yanked).toBe(false);
    expect(releases.get('19.0.1')?.yanked).toBe(true);
    expect(releases.get('18.1.0')?.yanked).toBe(true);
    expect(releases.get('18.1.1')?.yanked).toBe(false);
    expect(releases.get('0.1.0')?.yanked).toBe(false);
    expect(fake.asked).toEqual(['https://pypi.org/simple/av/']);
  });

  test('asks PyPI for the Simple API in JSON', async () => {
    const accepted: string[] = [];
    const fetch: Fetcher = async (_url, init) => {
      accepted.push(new Headers(init?.headers).get('accept') ?? '');
      return new Response(await recorded('pypi.json'));
    };
    await listed(fetch, 'python', 'av', signal, ignored);
    expect(accepted).toEqual(['application/vnd.pypi.simple.v1+json']);
  });

  test('takes a version with no file it can read as installable, so a file name it does not know never refuses a release', async () => {
    const body = JSON.stringify({
      versions: ['1.0', '2.0'],
      files: [{ filename: 'odd-1.0-win32.exe', yanked: true }],
    });
    const listing = await listed(registry([found(body)]).fetch, 'python', 'odd', signal, ignored);
    if (!listing.ok || !listing.value.known) throw new Error('odd was not listed');
    expect(listing.value.releases).toEqual([
      { version: '1.0', yanked: false },
      { version: '2.0', yanked: false },
    ]);
  });

  test('reads the recorded npm, crates.io and Go module proxy listings', async () => {
    const node = await listed(
      registry([found(await recorded('npm.json'))]).fetch,
      'node',
      'is-number',
      signal,
      ignored,
    );
    const rust = await listed(
      registry([found(await recorded('crates.txt'))]).fetch,
      'rust',
      'cfg-if',
      signal,
      ignored,
    );
    const go = await listed(
      registry([found(await recorded('go.txt'))]).fetch,
      'go',
      'github.com/BurntSushi/toml',
      signal,
      ignored,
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
    await listed(fake.fetch, 'node', '@scope/tool', signal, ignored);
    await listed(fake.fetch, 'rust', 'cfg-if', signal, ignored);
    await listed(fake.fetch, 'rust', 'syn', signal, ignored);
    await listed(fake.fetch, 'rust', 'cc', signal, ignored);
    await listed(fake.fetch, 'go', 'github.com/BurntSushi/toml', signal, ignored);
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
        ignored,
      );
      expect(listing).toEqual({ ok: true, value: { known: false } });
    }
  });

  test('maps a rate limit and an outage to temporary failures, so the step asks again', async () => {
    const cases = [
      [429, 'error_registry_rate_limited', 'rate_limited'],
      [408, 'error_registry_unavailable', 'unavailable'],
      [500, 'error_registry_unavailable', 'unavailable'],
      [502, 'error_registry_unavailable', 'unavailable'],
      [503, 'error_registry_unavailable', 'unavailable'],
      [504, 'error_registry_unavailable', 'unavailable'],
      [520, 'error_registry_unavailable', 'unavailable'],
      [521, 'error_registry_unavailable', 'unavailable'],
      [522, 'error_registry_unavailable', 'unavailable'],
      [523, 'error_registry_unavailable', 'unavailable'],
      [524, 'error_registry_unavailable', 'unavailable'],
    ] as const;
    for (const [status, code, kind] of cases) {
      const listing = await listed(
        registry([{ status, body: '' }]).fetch,
        'python',
        'av',
        signal,
        ignored,
      );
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
      ignored,
    );
    if (lost.ok) throw new Error('a lost call was taken as a listing');
    expect(lost.error).toMatchObject({ code: 'error_registry_unavailable', retry: 'temporary' });
    const refused = await listed(
      registry([new FetchRefused('not declared')]).fetch,
      'node',
      'is-number',
      signal,
      ignored,
    );
    if (refused.ok) throw new Error('a refused call was taken as a listing');
    expect(refused.error).toMatchObject({
      code: 'error_registry_fetch_refused',
      retry: 'permanent',
      progress: 'not_sent',
    });
  });

  test('judges nothing from an answer that says nothing of the releases, an unexpected status or a body it cannot read, and hears why with the raw facts', async () => {
    for (const answer of [
      { status: 403, body: 'blocked' },
      { status: 301, body: '' },
      found('<html>'),
      found('{}'),
    ]) {
      const heard: ProviderError[] = [];
      const listing = await listed(registry([answer]).fetch, 'python', 'av', signal, (failure) => {
        heard.push(failure);
      });
      expect(listing).toEqual({ ok: true, value: { known: false } });
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatchObject({ provider: 'pypi', retry: 'permanent' });
    }
    const heard: ProviderError[] = [];
    await listed(
      registry([{ status: 403, body: '' }]).fetch,
      'rust',
      'cfg-if',
      signal,
      (failure) => {
        heard.push(failure);
      },
    );
    expect(heard[0]).toMatchObject({ code: 'error_registry_unexpected', vendorCode: '403' });
  });
});

describe('probed', () => {
  test("confirms a Go pseudo-version from the proxy's recorded facts about its commit, and denies one the proxy does not know", async () => {
    const pseudo = 'v0.0.0-20161208181325-20d25e280405';
    const fake = registry([
      found(await recorded('pseudo.json')),
      { status: 404, body: 'unknown revision' },
    ]);
    expect(await probed(fake.fetch, 'go', 'gopkg.in/check.v1', pseudo, signal, ignored)).toEqual({
      ok: true,
      value: 'exists',
    });
    const other = 'v0.0.0-20161208181325-ffffffffffff';
    expect(await probed(fake.fetch, 'go', 'gopkg.in/check.v1', other, signal, ignored)).toEqual({
      ok: true,
      value: 'absent',
    });
    expect(fake.asked[0]).toBe(`https://proxy.golang.org/gopkg.in/check.v1/@v/${pseudo}.info`);
  });

  test("confirms a tagged Go version the proxy's cached list does not show yet, from its facts about that version", async () => {
    const fake = registry([
      found(JSON.stringify({ Version: 'v1.5.0', Time: '2026-12-01T00:00:00Z' })),
    ]);
    expect(
      await probed(fake.fetch, 'go', 'github.com/BurntSushi/toml', 'v1.5.0', signal, ignored),
    ).toEqual({
      ok: true,
      value: 'exists',
    });
    expect(fake.asked).toEqual([
      'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.5.0.info',
    ]);
  });

  test('reads a version of an ecosystem with no question about one version as absent, asking nothing', async () => {
    const fake = registry([]);
    expect(await probed(fake.fetch, 'python', 'av', '>19.0.2', signal, ignored)).toEqual({
      ok: true,
      value: 'absent',
    });
    expect(fake.asked).toEqual([]);
  });
});

describe('probed, unanswered', () => {
  test('answers unjudged, never absent, when the proxy answers a status that says nothing of the version', async () => {
    const heard: ProviderError[] = [];
    const answer = await probed(
      registry([{ status: 403, body: '' }]).fetch,
      'go',
      'example.com/module',
      'v1.0.0',
      signal,
      (failure) => {
        heard.push(failure);
      },
    );
    expect(answer).toEqual({ ok: true, value: 'unjudged' });
    expect(heard[0]).toMatchObject({ code: 'error_registry_unexpected', vendorCode: '403' });
  });
});

describe('the size cap', () => {
  test('stops reading an answer past the cap and judges nothing from it, hearing why', async () => {
    const chunk = new Uint8Array(1_048_576).fill(32);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        if (sent > maximumBytes + chunk.byteLength) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const fetch: Fetcher = async () => new Response(endless);
    const heard: ProviderError[] = [];
    const listing = await listed(fetch, 'node', 'next', signal, (failure) => {
      heard.push(failure);
    });
    expect(listing).toEqual({ ok: true, value: { known: false } });
    expect(heard[0]).toMatchObject({
      code: 'error_registry_too_large',
      retry: 'permanent',
      progress: 'bad_answer',
    });
  });
});

describe('dependencyHosts', () => {
  test('names every host the check asks, so the server guard lets each through and no other', async () => {
    const fake = registry(Array.from({ length: 5 }, () => ({ status: 404, body: '' })));
    await listed(fake.fetch, 'python', 'av', signal, ignored);
    await listed(fake.fetch, 'node', 'is-number', signal, ignored);
    await listed(fake.fetch, 'go', 'example.com/module', signal, ignored);
    await listed(fake.fetch, 'rust', 'cfg-if', signal, ignored);
    await probed(fake.fetch, 'go', 'example.com/module', 'v1.0.0', signal, ignored);
    const hosts = new Set(fake.asked.map((url) => new URL(url).hostname));
    expect([...hosts].toSorted()).toEqual([...dependencyHosts].toSorted());
  });
});
