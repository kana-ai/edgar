import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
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
  test("runs each setup step in a unit with the slot read-only and the project's cache writable", async () => {
    const { context, asked } = contextWith([]);
    await setupOf(context, [web])(slot, 'web', signal);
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

  test('logs a failed step with the end of its output and goes on to the next', async () => {
    const { context, asked } = contextWith([2]);
    await setupOf(context, [web])(slot, 'web', signal);
    expect(asked.log).toHaveLength(2);
    expect(asked.logged).toEqual([
      'warn project setup failed {"project":"web","step":"lancedb","code":2,"output":"error: linker cc not found"}',
      'info project setup finished {"project":"web","step":"assets"}',
    ]);
  });

  test('logs a step the launcher refuses, and runs nothing once the signal fired', async () => {
    const refused = contextWith([64, 0]);
    await setupOf(refused.context, [web])(slot, 'web', signal);
    expect(refused.asked.logged[0]).toBe(
      'warn project setup failed {"project":"web","step":"lancedb","reason":"error_check_refused"}',
    );
    const stopped = contextWith([]);
    const controller = new AbortController();
    controller.abort();
    await setupOf(stopped.context, [web])(slot, 'web', controller.signal);
    expect(stopped.asked.log).toEqual([]);
  });

  test('runs nothing for a project with no setup steps, and skips them with no cache folder', async () => {
    const plain = contextWith([]);
    await setupOf(plain.context, [web])(slot, 'api', signal);
    expect(plain.asked.log).toEqual([]);
    const uncached = contextWith([], false);
    await setupOf(uncached.context, [web])(slot, 'web', signal);
    expect(uncached.asked.log).toEqual([]);
    expect(uncached.asked.logged).toEqual([
      'warn project setup skipped {"project":"web","reason":"no cache folder is set"}',
    ]);
  });
});

describe('prepareOf', () => {
  test('readies the toolchains before it runs the setup steps', async () => {
    const order: string[] = [];
    const prepare = prepareOf(
      async (path) => {
        await Bun.sleep(1);
        order.push(`toolchains ${path}`);
      },
      async (path, project) => {
        order.push(`setup ${path} ${project}`);
      },
    );
    await prepare(slot, 'web', signal);
    expect(order).toEqual([`toolchains ${slot}`, `setup ${slot} web`]);
  });
});
