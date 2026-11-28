import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { mkdir, mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  goModCache,
  mirroredModules,
  mirrorEnvironment,
  requiredModules,
  toolchainsOf,
} from '../../src/cards/toolchains';

const root = await mkdtemp(join(tmpdir(), 'edgar-toolchains-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const toolchains = { cacheRoot: '/srv/cache', go: '/usr/local/go/bin/go' };

/**
 * Makes a slot holding a go.mod in each folder given.
 * @param name The slot's name.
 * @param folders The folders, relative to the slot.
 * @returns The slot's path.
 */
async function slotWith(name: string, folders: readonly string[]): Promise<string> {
  const slot = join(root, name);
  for (const folder of folders) {
    await mkdir(join(slot, folder), { recursive: true });
    await writeFile(join(slot, folder, 'go.mod'), 'module example.com/x\n');
  }
  return slot;
}

/**
 * Builds a fake host go: each module folder's answer to go env, a failed download for some, and every call made.
 * @param versions The version and root go env prints in each folder, by folder.
 * @param unfetched The folders whose download fails.
 * @returns The read effect, its calls and the log lines.
 */
function hostGo(
  versions: Readonly<Record<string, string>>,
  unfetched: readonly string[] = [],
): {
  readonly read: (argv: readonly string[]) => Promise<Result<string, string>>;
  readonly calls: string[];
  readonly logged: string[];
} {
  const calls: string[] = [];
  const logged: string[] = [];
  const read = async (argv: readonly string[]): Promise<Result<string, string>> => {
    const folder = argv[2] ?? '';
    calls.push(`${argv[3] ?? ''} ${folder}`);
    if (argv[3] === 'mod') return unfetched.includes(folder) ? err('it exited 1') : ok('');
    const version = versions[folder];
    return version === undefined ? err('it exited 1') : ok(`${version}\n`);
  };
  return { read, calls, logged };
}

describe('toolchainsOf', () => {
  test('links the newest toolchain any module asks for, and fetches every module but vendored ones', async () => {
    const slot = await slotWith('mixed', ['.', 'workers/a', 'vendor/dep', 'web/node_modules/x']);
    const go = hostGo(
      {
        [slot]: 'go1.27.10\n/srv/cache/go/mod/golang.org/toolchain@v0.0.1-go1.27.10.linux-amd64',
        [join(slot, 'workers/a')]: 'go1.27.9\n/usr/local/go',
      },
      [slot],
    );
    const logger = {
      log: (level: string, message: string) => go.logged.push(`${level} ${message}`),
    };
    await toolchainsOf(toolchains, go.read, logger)(slot);
    expect(go.calls.toSorted()).toEqual(
      [
        `env ${slot}`,
        `env ${join(slot, 'workers/a')}`,
        `mod ${slot}`,
        `mod ${join(slot, 'workers/a')}`,
      ].toSorted(),
    );
    const bin = join(slot, '.git', 'edgar-home', 'bin');
    expect(await readlink(join(bin, 'go'))).toBe(
      '/srv/cache/go/mod/golang.org/toolchain@v0.0.1-go1.27.10.linux-amd64/bin/go',
    );
    expect(await readlink(join(bin, 'gofmt'))).toBe(
      '/srv/cache/go/mod/golang.org/toolchain@v0.0.1-go1.27.10.linux-amd64/bin/gofmt',
    );
    expect(go.logged).toEqual(['warn go modules not fetched', 'info go toolchain ready']);
  });

  test('picks the newest toolchain whichever module asks for it first', async () => {
    const newest = '/srv/cache/go/mod/golang.org/toolchain@v0.0.1-go1.27.10.linux-amd64';
    for (const [name, first, second] of [
      ['older-root', 'go1.27.9\n/usr/local/go', `go1.27.10\n${newest}`],
      ['newer-root', `go1.27.10\n${newest}`, 'go1.27.9\n/usr/local/go'],
    ] as const) {
      const slot = await slotWith(name, ['.', 'workers/a']);
      const go = hostGo({ [slot]: first, [join(slot, 'workers/a')]: second });
      await toolchainsOf(toolchains, go.read, { log: () => undefined })(slot);
      expect(await readlink(join(slot, '.git', 'edgar-home', 'bin', 'go'))).toBe(
        `${newest}/bin/go`,
      );
    }
  });

  test('prepares nothing for a slot with no Go module, or with no toolchain cache', async () => {
    const slot = await slotWith('plain', []);
    await mkdir(slot, { recursive: true });
    const go = hostGo({});
    const logger = { log: () => undefined };
    await toolchainsOf(toolchains, go.read, logger)(slot);
    const gomod = await slotWith('unset', ['.']);
    await toolchainsOf(undefined, go.read, logger)(gomod);
    expect(go.calls).toEqual([]);
  });

  test('links nothing when no module could name its toolchain', async () => {
    const slot = await slotWith('offline', ['.']);
    const go = hostGo({}, [slot]);
    const logger = {
      log: (level: string, message: string) => go.logged.push(`${level} ${message}`),
    };
    await toolchainsOf(toolchains, go.read, logger)(slot);
    expect(go.logged).toEqual(['warn go modules not fetched', 'warn go toolchain not fetched']);
    expect(await Bun.file(join(slot, '.git', 'edgar-home', 'bin', 'go')).exists()).toBe(false);
  });

  test('keeps the module cache under the toolchain cache', () => {
    expect(goModCache('/srv/cache')).toBe('/srv/cache/go/mod');
  });

  test('downloads a private module from the workspace mirror that has its repository name', async () => {
    const slot = join(root, 'private');
    await mkdir(slot, { recursive: true });
    await writeFile(
      join(slot, 'go.mod'),
      'module example.com/app\n\nrequire (\n\tgithub.com/acme/go-lancedb v0.0.0-20261101000000-0123456789ab\n\trsc.io/quote v1.5.2\n)\n',
    );
    const mirror = join(root, 'mirrors', 'octo', 'go-lancedb.git');
    await mkdir(mirror, { recursive: true });
    const seen: Readonly<Record<string, string>>[] = [];
    const read = async (
      argv: readonly string[],
      environment: Readonly<Record<string, string>>,
    ): Promise<Result<string, string>> => {
      if (argv[3] === 'mod') seen.push(environment);
      return argv[3] === 'mod' ? ok('') : ok('go1.27.4\n/usr/local/go\n');
    };
    const mirrors = [
      { name: 'octo/go-lancedb', path: mirror, url: 'https://github.com/octo/go-lancedb' },
      {
        name: 'octo/quote-tools',
        path: join(root, 'mirrors', 'octo', 'quote-tools.git'),
        url: 'https://github.com/octo/quote-tools',
      },
    ];
    await toolchainsOf(toolchains, read, { log: () => undefined }, mirrors)(slot);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      GOPRIVATE: 'github.com/acme/go-lancedb',
      GONOSUMDB: 'github.com/acme/go-lancedb',
      GOPROXY: 'https://proxy.golang.org,direct',
      GOSUMDB: 'sum.golang.org',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.file://${mirror}.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://github.com/acme/go-lancedb',
    });
  });

  test('downloads as before when no mirror stands in, or the mirror is not on the host yet', async () => {
    const slot = join(root, 'public');
    await mkdir(slot, { recursive: true });
    await writeFile(
      join(slot, 'go.mod'),
      'module example.com/app\n\nrequire rsc.io/quote v1.5.2\n',
    );
    const seen: Readonly<Record<string, string>>[] = [];
    const read = async (
      argv: readonly string[],
      environment: Readonly<Record<string, string>>,
    ): Promise<Result<string, string>> => {
      if (argv[3] === 'mod') seen.push(environment);
      return ok('go1.27.4\n/usr/local/go\n');
    };
    const absent = [
      {
        name: 'octo/quote',
        path: join(root, 'mirrors', 'octo', 'quote.git'),
        url: 'https://github.com/octo/quote',
      },
    ];
    await toolchainsOf(toolchains, read, { log: () => undefined }, absent)(slot);
    expect(seen[0]?.['GOPROXY']).toBe('https://proxy.golang.org');
    expect(seen[0]?.['GOPRIVATE']).toBeUndefined();
    expect(seen[0]?.['GIT_CONFIG_COUNT']).toBeUndefined();
  });

  test('fetches the mirror a required module needs when no run has used its repository yet', async () => {
    const slot = join(root, 'unfetched');
    await mkdir(slot, { recursive: true });
    await writeFile(
      join(slot, 'go.mod'),
      'module example.com/app\n\nrequire github.com/octo/quote v1.5.2\n',
    );
    const seen: Readonly<Record<string, string>>[] = [];
    const read = async (
      argv: readonly string[],
      environment: Readonly<Record<string, string>>,
    ): Promise<Result<string, string>> => {
      if (argv[3] === 'mod') seen.push(environment);
      return ok('go1.27.4\n/usr/local/go\n');
    };
    const absent = {
      name: 'octo/quote',
      path: join(root, 'mirrors', 'octo', 'quote.git'),
      url: 'https://github.com/octo/quote',
    };
    const fetched: string[] = [];
    const refresh = async (mirror: { readonly url: string }): Promise<boolean> => {
      fetched.push(mirror.url);
      return true;
    };
    await toolchainsOf(toolchains, read, { log: () => undefined }, [absent], refresh)(slot);
    expect(fetched).toEqual(['https://github.com/octo/quote']);
    expect(seen[0]?.['GOPRIVATE']).toBe('github.com/octo/quote');
  });
});

describe('requiredModules', () => {
  test('reads single requires and require blocks, without comments or other directives', () => {
    const text = [
      'module example.com/app',
      'go 1.27.4',
      'require example.com/one v1.0.0',
      'require (',
      '\texample.com/two v1.2.0 // indirect',
      '\t// a comment line',
      '',
      '\texample.com/three v0.0.0-20261101000000-0123456789ab',
      ')',
      'replace example.com/four => ../four',
      'exclude example.com/five v1.0.0',
    ].join('\n');
    expect(requiredModules(text)).toEqual([
      'example.com/one',
      'example.com/two',
      'example.com/three',
    ]);
  });
});

describe('mirroredModules', () => {
  const mirrors = [
    {
      name: 'octo/go-lancedb',
      path: '/srv/mirrors/octo/go-lancedb.git',
      url: 'https://github.com/octo/go-lancedb',
    },
    { name: 'octo/web', path: '/srv/mirrors/octo/web.git', url: 'https://github.com/octo/web' },
    { name: 'other/web', path: '/srv/mirrors/other/web.git', url: 'https://github.com/other/web' },
  ];

  test('matches a module on the whole name of one mirrored repository only', () => {
    expect(
      mirroredModules(
        [
          'github.com/acme/go-lancedb',
          'github.com/acme/go-lancedb',
          'github.com/acme/go',
          'github.com/acme/go-lancedb-extra',
          'github.com/acme/go-lancedb/v2',
          'github.com/acme/web',
          'go-lancedb',
        ],
        mirrors,
      ),
    ).toEqual([
      {
        module: 'github.com/acme/go-lancedb',
        mirror: '/srv/mirrors/octo/go-lancedb.git',
      },
    ]);
  });
});

describe('mirrorEnvironment', () => {
  test('makes the mirrored modules private and rewrites each one to its mirror', () => {
    expect(
      mirrorEnvironment([
        { module: 'github.com/a/one', mirror: '/m/a/one.git' },
        { module: 'gitlab.com/b/two', mirror: '/m/b/two.git' },
      ]),
    ).toEqual({
      GOPRIVATE: 'github.com/a/one,gitlab.com/b/two',
      GONOSUMDB: 'github.com/a/one,gitlab.com/b/two',
      GOPROXY: 'https://proxy.golang.org,direct',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'url.file:///m/a/one.git.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://github.com/a/one',
      GIT_CONFIG_KEY_1: 'url.file:///m/b/two.git.insteadOf',
      GIT_CONFIG_VALUE_1: 'https://gitlab.com/b/two',
    });
  });

  test('adds nothing when no module is mirrored', () => {
    expect(mirrorEnvironment([])).toEqual({});
  });
});
