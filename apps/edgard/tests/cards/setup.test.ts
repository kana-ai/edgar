import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import { runId } from '@edgar/core';
import type { HostFacts } from '@edgar/runtime';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UnitContext } from '../../src/cards/checks';
import { prepareOf, setupOf } from '../../src/cards/setup';

const root = await mkdtemp(join(tmpdir(), 'edgar-setup-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const slot = '/srv/slots/0195f0a0-0000-7000-8000-0000000000a1';
const launcher = '/usr/local/sbin/edgar-session-run';
const everything: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

const web = {
  folder: '/w/projects/web',
  file: ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/octo/web.git' }],
    setup: [
      { name: 'lancedb', run: 'make build-rust' },
      { name: 'assets', run: 'make assets' },
    ],
  }),
};

/** What a fake host was asked, in order. */
interface Asked {
  readonly log: string[];
  readonly files: string[];
  readonly logged: string[];
}

/**
 * Builds a unit context over fake effects.
 * @param codes The exit code of each launched command, in order; 0 past the end.
 * @param cached Whether a folder of the project caches is set.
 * @returns The context and what it was asked.
 */
function contextWith(
  codes: readonly number[],
  cached = true,
): { readonly context: UnitContext; readonly asked: Asked } {
  const asked: Asked = { log: [], files: [], logged: [] };
  let launched = 0;
  const context: UnitContext = {
    sessionRoot: '/srv/sessions',
    searchPath: '/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    goModCache: '/srv/cache/go/mod',
    projectCaches: cached ? join(root, 'projects') : undefined,
    effects: {
      write: (_path, text) => {
        asked.files.push(text);
        return { ok: true, value: undefined };
      },
      run: async () => 0,
      capture: async (argv) => {
        asked.log.push(`run ${argv.join(' ')}`);
        const code = codes[launched] ?? 0;
        launched += 1;
        return { code, output: code === 0 ? '' : 'error: linker cc not found\n' };
      },
    },
    secrets: [],
    facts: async () => everything,
    logger: {
      log: (level, message, fields) => {
        asked.logged.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`);
      },
    },
  };
  return { context, asked };
}

const signal = new AbortController().signal;

describe('setupOf', () => {
  test("runs each setup step in a unit with the slot read-only and the project's cache writable, and says the checkout is ready", async () => {
    const { context, asked } = contextWith([]);
    expect(await setupOf(context, [web])(slot, 'web', signal)).toBe(true);
    const cache = join(root, 'projects', 'web');
    expect((await stat(cache)).isDirectory()).toBe(true);
    expect(asked.log).toEqual([
      `run sudo -n ${launcher} ${asked.log[0]?.split(' ')[4] ?? ''} ro ${slot} 6442450944 1024 3600 --cache ${cache} -- /bin/sh -c make build-rust`,
      `run sudo -n ${launcher} ${asked.log[1]?.split(' ')[4] ?? ''} ro ${slot} 6442450944 1024 3600 --cache ${cache} -- /bin/sh -c make assets`,
    ]);
    expect(asked.files[0]).toContain(`EDGAR_PROJECT_CACHE="${cache}"`);
    expect(asked.files[0]).toContain('HTTPS_PROXY="http://127.0.0.1:7002"');
    expect(asked.files[0]).toContain('GOMODCACHE="/srv/cache/go/mod"');
  });

  test('logs a failed step with the end of its output, goes on to the next, and says the checkout is not ready', async () => {
    const { context, asked } = contextWith([2]);
    expect(await setupOf(context, [web])(slot, 'web', signal)).toBe(false);
    expect(asked.log).toHaveLength(2);
    expect(asked.logged).toEqual([
      'warn project setup failed {"project":"web","step":"lancedb","code":2,"output":"error: linker cc not found"}',
      'info project setup finished {"project":"web","step":"assets"}',
    ]);
  });

  test('logs a step the launcher refuses, and runs nothing once the signal fired; neither checkout is ready', async () => {
    const refused = contextWith([64, 0]);
    expect(await setupOf(refused.context, [web])(slot, 'web', signal)).toBe(false);
    expect(refused.asked.logged[0]).toBe(
      'warn project setup failed {"project":"web","step":"lancedb","reason":"error_check_refused"}',
    );
    const stopped = contextWith([]);
    const controller = new AbortController();
    controller.abort();
    expect(await setupOf(stopped.context, [web])(slot, 'web', controller.signal)).toBe(false);
    expect(stopped.asked.log).toEqual([]);
  });

  test('runs nothing for a project with no setup steps, which is ready, and skips them with no cache folder, which is not', async () => {
    const plain = contextWith([]);
    expect(await setupOf(plain.context, [web])(slot, 'api', signal)).toBe(true);
    expect(plain.asked.log).toEqual([]);
    const uncached = contextWith([], false);
    expect(await setupOf(uncached.context, [web])(slot, 'web', signal)).toBe(false);
    expect(uncached.asked.log).toEqual([]);
    expect(uncached.asked.logged).toEqual([
      'warn project setup skipped {"project":"web","reason":"no cache folder is set"}',
    ]);
  });
});

describe('prepareOf', () => {
  test('readies the toolchains before it runs the setup steps, and says what the setup said', async () => {
    const order: string[] = [];
    const prepare = prepareOf(
      async (path, project, run) => {
        await Bun.sleep(1);
        order.push(`toolchains ${path} ${project} ${run ?? ''}`);
      },
      async (path, project) => {
        order.push(`setup ${path} ${project}`);
        return false;
      },
    );
    const run = runId.parse(crypto.randomUUID());
    expect(await prepare(slot, 'web', signal, run)).toBe(false);
    expect(order).toEqual([`toolchains ${slot} web ${run}`, `setup ${slot} web`]);
  });
});
