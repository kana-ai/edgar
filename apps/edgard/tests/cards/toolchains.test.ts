import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import { err, ok, runId, type Result } from '@edgar/core';
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  declaredMirrors,
  freshMirrors,
  goModCache,
  goPrivateFile,
  mirroredModules,
  mirrorEnvironment,
  requiredModules,
  toolchainsOf,
  type ToolchainContext,
} from '../../src/cards/toolchains';

const root = await mkdtemp(join(tmpdir(), 'edgar-toolchains-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const cacheRoot = join(root, 'cache');
const runsRoot = join(root, 'runs');
const searchPath = join(root, 'session-bin');
const installs = join(root, 'installs');

/**
 * Writes an executable file, making its folder.
 * @param path The file.
 * @returns Once written.
 */
async function executable(path: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '#!/bin/sh\n');
  await chmod(path, 0o755);
}

await executable(join(cacheRoot, 'mise', '2026.11.14', 'mise'));
await executable(join(searchPath, 'make'));
await executable(join(installs, 'go', 'bin', 'go'));
await executable(join(installs, 'go', 'bin', 'gofmt'));
await executable(join(installs, 'actionlint', 'actionlint'));
await writeFile(join(installs, 'actionlint', 'README.md'), 'a readme\n');

/** The folders of each fake tool's programs. */
const folders: Readonly<Record<string, string>> = {
  go: join(installs, 'go', 'bin'),
  actionlint: join(installs, 'actionlint'),
};

/**
 * Makes a slot holding a go.mod in each folder given, and other files by path.
 * @param name The slot's name.
 * @param modules The module folders, relative to the slot.
 * @param files Other files, by path relative to the slot.
 * @returns The slot's path.
 */
async function slotWith(
  name: string,
  modules: readonly string[],
  files: Readonly<Record<string, string>> = {},
): Promise<string> {
  const slot = join(root, name);
  await mkdir(slot, { recursive: true });
  for (const folder of modules) {
    await mkdir(join(slot, folder), { recursive: true });
    await writeFile(join(slot, folder, 'go.mod'), 'module example.com/x\n\ngo 1.24.3\n');
  }
  for (const [path, text] of Object.entries(files)) await writeFile(join(slot, path), text);
  return slot;
}

/**
 * Answers a fake `go mod download` of module versions: each version but those of gopkg.in gets its zip in the cache, and the command fails when one does not.
 * @param versions The versions asked for, as `module@version`.
 * @param download The module cache's download folder.
 * @returns What the command printed, or why it failed.
 */
async function fetchedZips(
  versions: readonly string[],
  download: string,
): Promise<Result<string, string>> {
  let failed = false;
  for (const version of versions) {
    if (version === 'all') continue;
    if (version.startsWith('gopkg.in/')) failed = true;
    else {
      const [module = '', tag = ''] = version.split('@');
      const escaped = module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
      await mkdir(join(download, escaped, '@v'), { recursive: true });
      await writeFile(join(download, escaped, '@v', `${tag}.zip`), '');
    }
  }
  return failed ? err('it exited 1: 410 Gone') : ok('');
}

/**
 * Answers git for fake mirrors: a mirror listed with a text has that go.mod on HEAD, one listed with null is cloned with no go.mod, and any other is not cloned.
 * @param texts The go.mod of each mirror, by its `--git-dir=` argument.
 * @returns The read effect.
 */
function gitRead(texts: Readonly<Record<string, string | null>>): ToolchainContext['read'] {
  return (argv) => {
    const text = texts[argv[1] ?? ''];
    if (text === undefined) return Promise.resolve(err('it exited 128: not a git repository'));
    if (argv[2] === 'ls-tree')
      return Promise.resolve(ok(text === null ? '' : '100644 blob 0a1b\tgo.mod\n'));
    return Promise.resolve(text === null ? err('it exited 128') : ok(text));
  };
}

/** The module path each mirror's own go.mod declares, by mirror folder; a mirror not here has no readable go.mod. */
const declaredModules = new Map([
  [join(root, 'mirrors', 'octo', 'go-lancedb.git'), 'github.com/acme/go-lancedb'],
  [join(root, 'mirrors', 'octo', 'web.git'), 'github.com/octo/web'],
]);

/**
 * Builds a fake host: mise picks the version asked, or 9.9.9 for latest, and installs every tool with a fake folder; go fails to download the modules of some folders. It keeps every call.
 * @param unfetched The module folders whose download fails.
 * @returns The read effect, the calls and the Go environments.
 */
function hostWith(unfetched: readonly string[] = []) {
  const calls: string[] = [];
  const goEnvironments: Readonly<Record<string, string>>[] = [];
  const read = async (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ): Promise<Result<string, string>> => {
    const [, , folder = '', verb = '', spec = ''] = argv;
    if (argv[0] === 'git') {
      const declared = declaredModules.get(argv[1]?.replace('--git-dir=', '') ?? '');
      return gitRead(declared === undefined ? {} : { [argv[1] ?? '']: `module ${declared}\n` })(
        argv,
        environment,
      );
    }
    if (verb === 'mod' && spec === 'graph') return ok('');
    calls.push(`${verb} ${verb === 'mod' ? folder : spec}`);
    const name = spec.split('@')[0] ?? '';
    if (verb === 'mod') goEnvironments.push(environment);
    if (verb === 'mod') return unfetched.includes(folder) ? err('it exited 1') : ok('');
    if (verb === 'latest' && folders[name] === undefined)
      return err('it exited 1: mise ERROR not found');
    if (verb === 'latest') return ok(`${spec.split('@')[1] ?? '9.9.9'}\n`);
    return verb === 'bin-paths' ? ok(`${folders[name] ?? ''}\n`) : ok('');
  };
  return { read, calls, goEnvironments };
}

/**
 * Builds a project file with checks.
 * @param checks The checks' shell lines, by name.
 * @returns The project.
 */
function projectWith(checks: Readonly<Record<string, string>>) {
  return {
    folder: '/w/projects/web',
    file: ProjectFile.parse({
      project: { name: 'web' },
      repositories: [{ url: 'https://github.com/octo/web.git' }],
      checks: Object.entries(checks).map(([name, run]) => ({ name, run })),
      setup: [{ name: 'native', run: 'make native' }],
    }),
  };
}

/**
 * Builds the toolchain context over a fake host.
 * @param read The host's read effect.
 * @param overrides What differs.
 * @returns The context and the log lines.
 */
function contextWith(read: ToolchainContext['read'], overrides: Partial<ToolchainContext> = {}) {
  const logged: string[] = [];
  const context: ToolchainContext = {
    toolchains: { cacheRoot },
    read,
    download: async () => err('offline'),
    logger: {
      log: (level, message) => {
        logged.push(`${level} ${message}`);
      },
    },
    projects: [projectWith({ lint: 'actionlint -color', unit: 'go test ./...' })],
    searchPath,
    runsRoot,
    ...overrides,
  };
  return { context, logged };
}

describe('toolchainsOf', () => {
  test('installs what the checkout pins and its checks run, links their programs first on its PATH, fetches its Go modules and records it on the run', async () => {
    const slot = await slotWith('mixed', ['.', 'workers/a', 'vendor/dep', 'web/node_modules/x']);
    const host = hostWith([slot]);
    const { context, logged } = contextWith(host.read);
    const run = runId.parse(crypto.randomUUID());
    await toolchainsOf(context)(slot, 'web', run);
    expect(host.calls).toEqual([
      'latest go@1.24.3',
      'install go@1.24.3',
      'bin-paths go@1.24.3',
      'latest actionlint',
      'install actionlint@9.9.9',
      'bin-paths actionlint@9.9.9',
      `mod ${slot}`,
      `mod ${join(slot, 'workers/a')}`,
    ]);
    const bin = join(slot, '.git', 'edgar-home', 'bin');
    expect(await readlink(join(bin, 'go'))).toBe(join(folders.go ?? '', 'go'));
    expect(await readlink(join(bin, 'gofmt'))).toBe(join(folders.go ?? '', 'gofmt'));
    expect(await readlink(join(bin, 'actionlint'))).toBe(
      join(folders.actionlint ?? '', 'actionlint'),
    );
    expect(await Bun.file(join(bin, 'README.md')).exists()).toBe(false);
    expect(host.goEnvironments[0]).toMatchObject({
      PATH: `${folders.go}:/usr/bin:/bin`,
      GOMODCACHE: join(cacheRoot, 'go', 'mod'),
      GOTOOLCHAIN: 'local',
    });
    expect(JSON.parse(await readFile(join(runsRoot, run, 'toolchains.json'), 'utf8'))).toEqual({
      tools: [
        { name: 'go', asked: '1.24.3', version: '1.24.3', source: 'go.mod' },
        { name: 'actionlint', asked: 'latest', version: '9.9.9', source: 'check lint' },
      ],
      missing: [],
    });
    expect(logged).toEqual([
      'warn go modules not fetched',
      'info tool installed',
      'info tool installed',
    ]);
  });

  test('records a tool mise cannot install with its problem, and readies the others', async () => {
    const slot = await slotWith('unknown', []);
    const host = hostWith();
    const { context, logged } = contextWith(host.read, {
      projects: [projectWith({ lint: 'nosuchtool && actionlint' })],
    });
    const run = runId.parse(crypto.randomUUID());
    await toolchainsOf(context)(slot, 'web', run);
    const record: unknown = JSON.parse(
      await readFile(join(runsRoot, run, 'toolchains.json'), 'utf8'),
    );
    expect(record).toMatchObject({
      missing: [
        {
          name: 'nosuchtool',
          version: 'latest',
          source: 'check lint',
          code: 'error_toolchain_not_installed',
        },
      ],
      tools: [{ name: 'actionlint' }],
    });
    expect(logged).toEqual(['info tool installed', 'warn tool not installed']);
  });

  test('a check that calls a workspace script asks for no tool of that name', async () => {
    const scripts = join(root, 'workspace-bin');
    await executable(join(scripts, 'qa-tests'));
    const slot = await slotWith('scripts', []);
    const host = hostWith();
    const { context, logged } = contextWith(host.read, {
      projects: [projectWith({ qa: 'qa-tests && actionlint' })],
      scripts,
    });
    const run = runId.parse(crypto.randomUUID());
    await toolchainsOf(context)(slot, 'web', run);
    expect(
      JSON.parse(await readFile(join(runsRoot, run, 'toolchains.json'), 'utf8')),
    ).toMatchObject({
      tools: [{ name: 'actionlint' }],
      missing: [],
    });
    expect(logged).toEqual(['info tool installed']);
  });

  test('records every tool missing when mise cannot be readied, and tries again on the next checkout', async () => {
    const asked: string[] = [];
    const { context } = contextWith(hostWith().read, {
      toolchains: { cacheRoot: join(root, 'empty-cache') },
      download: async (url) => {
        asked.push(url);
        return err('it answered 503');
      },
    });
    const prepare = toolchainsOf(context);
    const run = runId.parse(crypto.randomUUID());
    await prepare(await slotWith('first', []), 'web', run);
    await prepare(await slotWith('second', []), 'web');
    const record: unknown = JSON.parse(
      await readFile(join(runsRoot, run, 'toolchains.json'), 'utf8'),
    );
    expect(record).toMatchObject({
      missing: [
        { name: 'actionlint', code: 'error_toolchain_installer_unavailable' },
        { name: 'go', code: 'error_toolchain_installer_unavailable' },
      ],
    });
    expect(asked).toHaveLength(2);
  });

  test('prepares nothing with no toolchain cache, and readies no mise when no tool is wanted', async () => {
    const slot = await slotWith('plain', ['.']);
    const host = hostWith();
    const asked: string[] = [];
    const download = async (url: string): Promise<Result<Uint8Array, string>> => {
      asked.push(url);
      return err('offline');
    };
    await toolchainsOf(contextWith(host.read, { toolchains: undefined }).context)(slot, 'web');
    const quiet = contextWith(host.read, {
      toolchains: { cacheRoot: join(root, 'unused-cache') },
      download,
      projects: [projectWith({ lint: 'make lint' })],
    });
    await toolchainsOf(quiet.context)(await slotWith('nothing', []), 'web');
    expect(host.calls).toEqual([]);
    expect(asked).toEqual([]);
  });

  test('keeps the module cache under the toolchain cache', () => {
    expect(goModCache('/srv/cache')).toBe('/srv/cache/go/mod');
  });

  test('downloads a private module from the workspace mirror that has its repository name', async () => {
    const slot = await slotWith('private', [], {
      'go.mod':
        'module example.com/app\n\ngo 1.24.3\n\nrequire (\n\tgithub.com/acme/go-lancedb v0.0.0-20261101000000-0123456789ab\n\trsc.io/quote v1.5.2\n)\n',
    });
    const mirror = join(root, 'mirrors', 'octo', 'go-lancedb.git');
    await mkdir(mirror, { recursive: true });
    const host = hostWith();
    const mirrors = [
      { name: 'octo/go-lancedb', path: mirror, url: 'https://github.com/octo/go-lancedb' },
      {
        name: 'octo/quote-tools',
        path: join(root, 'mirrors', 'octo', 'quote-tools.git'),
        url: 'https://github.com/octo/quote-tools',
      },
    ];
    await toolchainsOf(contextWith(host.read, { mirrors }).context)(slot, 'web');
    expect(host.goEnvironments).toHaveLength(1);
    expect(host.goEnvironments[0]).toMatchObject({
      GOPRIVATE: 'github.com/acme/go-lancedb',
      GONOSUMDB: 'github.com/acme/go-lancedb',
      GOPROXY: 'https://proxy.golang.org,direct',
      GOSUMDB: 'sum.golang.org',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.file://${mirror}.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://github.com/acme/go-lancedb',
    });
    expect(await readFile(goPrivateFile(slot), 'utf8')).toBe('github.com/acme/go-lancedb\n');
  });

  test("fetches the whole module graph of each Go module, then the zip of each version in that graph the cache holds only the go.mod of, never another project's or a mirrored one, and tries a failed one again only the next day", async () => {
    const slot = await slotWith('graph', ['.']);
    const download = join(goModCache(cacheRoot), 'cache', 'download');
    for (const [path, extensions] of [
      ['github.com/!burnt!sushi/toml/@v/v1.4.0', ['info', 'mod']],
      ['github.com/!burnt!sushi/toml/@v/v1.5.0', ['info', 'mod', 'zip']],
      ['gopkg.in/check.v1/@v/v0.0.0-20161208181325-20d25e280405', ['mod']],
      ['golang.org/x/text/@v/v0.3.0', ['mod']],
      ['github.com/acme/go-lancedb/@v/v0.0.0-20261101000000-0123456789ab', ['mod']],
    ] as const)
      for (const extension of extensions) {
        await mkdir(join(download, path, '..'), { recursive: true });
        await writeFile(join(download, `${path}.${extension}`), '');
      }
    const graph = [
      'example.com/x github.com/BurntSushi/toml@v1.5.0',
      'example.com/x github.com/acme/go-lancedb@v0.0.0-20261101000000-0123456789ab',
      'github.com/BurntSushi/toml@v1.5.0 github.com/BurntSushi/toml@v1.4.0',
      'github.com/BurntSushi/toml@v1.5.0 gopkg.in/check.v1@v0.0.0-20161208181325-20d25e280405',
      'example.com/x go@1.24.3',
    ].join('\n');
    const commands: string[] = [];
    const read: ToolchainContext['read'] = (argv) => {
      if (argv[3] !== 'mod') return hostWith().read(argv, {});
      commands.push(argv.slice(1).join(' ').replace(slot, '<slot>').replace(cacheRoot, '<cache>'));
      if (argv[4] === 'graph') return Promise.resolve(ok(`${graph}\n`));
      return fetchedZips(argv.slice(5), download);
    };
    const mirrors = [
      {
        name: 'octo/go-lancedb',
        path: join(root, 'mirrors', 'octo', 'go-lancedb.git'),
        url: 'https://github.com/octo/go-lancedb',
      },
    ];
    const { context, logged } = contextWith(read, {
      mirrors,
      refresh: () => Promise.resolve(false),
    });
    const step = toolchainsOf(context);
    await step(slot, 'web');
    await step(slot, 'web');
    await rm(join(goModCache(cacheRoot), 'cache'), { recursive: true, force: true });
    const once = ['-C <slot> mod download all', '-C <slot> mod graph'];
    expect(commands).toEqual([
      ...once,
      '-C <cache> mod download github.com/BurntSushi/toml@v1.4.0 gopkg.in/check.v1@v0.0.0-20161208181325-20d25e280405',
      ...once,
    ]);
    expect(logged.filter((line) => line === 'warn go module zips not fetched')).toHaveLength(1);
  });

  test('fetches the zips a graph lacks in commands of at most 100 versions', async () => {
    const slot = await slotWith('many', ['.']);
    const download = join(goModCache(cacheRoot), 'cache', 'download');
    const versions = Array.from(
      { length: 101 },
      (_, index) => `example.com/m${String(index).padStart(3, '0')}@v1.0.0`,
    );
    for (const version of versions) {
      const [module = '', tag = ''] = version.split('@');
      await mkdir(join(download, module, '@v'), { recursive: true });
      await writeFile(join(download, module, '@v', `${tag}.mod`), '');
    }
    const sizes: number[] = [];
    const read: ToolchainContext['read'] = (argv) => {
      if (argv[3] !== 'mod') return hostWith().read(argv, {});
      if (argv[4] === 'graph')
        return Promise.resolve(
          ok(versions.map((version) => `example.com/x ${version}`).join('\n')),
        );
      if (argv[5] !== 'all') sizes.push(argv.length - 5);
      return fetchedZips(argv.slice(5), download);
    };
    await toolchainsOf(contextWith(read).context)(slot, 'web');
    await rm(join(goModCache(cacheRoot), 'cache'), { recursive: true, force: true });
    expect(sizes).toEqual([100, 1]);
  });

  test('takes no module path from a go.mod that is not a Go module path, so a hostile go.mod makes nothing private and writes nothing', async () => {
    const slot = await slotWith('hostile', [], {
      'go.mod': 'module example.com/app\n\ngo 1.24.3\n\nrequire x,*,y/web v1.0.0\n',
    });
    const host = hostWith();
    const mirrors = [
      {
        name: 'octo/web',
        path: join(root, 'mirrors', 'octo', 'web.git'),
        url: 'https://github.com/octo/web',
      },
    ];
    await toolchainsOf(
      contextWith(host.read, { mirrors, refresh: () => Promise.resolve(true) }).context,
    )(slot, 'web');
    expect(host.goEnvironments[0]?.['GOPRIVATE']).toBeUndefined();
    expect(await readFile(goPrivateFile(slot), 'utf8')).toBe('');
  });

  test('downloads as before when no mirror stands in, or the mirror is not on the host yet', async () => {
    const slot = await slotWith('public', [], {
      'go.mod': 'module example.com/app\n\ngo 1.24.3\n\nrequire github.com/octo/quote v1.5.2\n',
    });
    const host = hostWith();
    const absent = [
      {
        name: 'octo/quote',
        path: join(root, 'mirrors', 'octo', 'quote.git'),
        url: 'https://github.com/octo/quote',
      },
    ];
    await toolchainsOf(contextWith(host.read, { mirrors: absent }).context)(slot, 'web');
    expect(host.goEnvironments[0]?.['GOPROXY']).toBe('https://proxy.golang.org');
    expect(host.goEnvironments[0]?.['GOPRIVATE']).toBeUndefined();
    expect(host.goEnvironments[0]?.['GIT_CONFIG_COUNT']).toBeUndefined();
    expect(await readFile(goPrivateFile(slot), 'utf8')).toBe('github.com/octo/quote\n');
  });

  test('fetches the mirror a required module needs when no run has used its repository yet', async () => {
    const slot = await slotWith('unfetched', [], {
      'go.mod': 'module example.com/app\n\ngo 1.24.3\n\nrequire github.com/octo/quote v1.5.2\n',
    });
    const host = hostWith();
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
    await toolchainsOf(contextWith(host.read, { mirrors: [absent], refresh }).context)(slot, 'web');
    expect(fetched).toEqual(['https://github.com/octo/quote']);
    expect(host.goEnvironments[0]?.['GOPRIVATE']).toBe('github.com/octo/quote');
    expect(host.goEnvironments[0]?.['GOVCS']).toBe('private:git,public:off');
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

  test('keeps only Go module paths, never a list, a pattern, a space or a path with no host', () => {
    const text = [
      'require (',
      '\tgithub.com/BurntSushi/toml v1.5.0',
      '\tgopkg.in/check.v1 v0.0.0-20161208181325-20d25e280405',
      '\tx,*,y/web v1.0.0',
      '\tgithub.com/acme/*  v1.0.0',
      '\tgithub.com/acme/[web] v1.0.0',
      '\tgithub.com/acme/we?b v1.0.0',
      '\tlocalhost/web v1.0.0',
      '\tgithub.com/acme/../web v1.0.0',
      '\tGitHub.com/acme/web v1.0.0',
      '\t"github.com/acme/quoted" v1.0.0',
      ')',
    ].join('\n');
    expect(requiredModules(text)).toEqual(['github.com/BurntSushi/toml', 'gopkg.in/check.v1']);
  });
});

describe('mirroredModules', () => {
  const errors = {
    name: 'octo/errors',
    path: '/srv/mirrors/octo/errors.git',
    url: 'https://github.com/octo/errors',
    module: 'github.com/octo/errors',
  };
  const quote = {
    name: 'octo/quote',
    path: '/srv/mirrors/octo/quote.git',
    url: 'https://github.com/octo/quote',
    module: 'github.com/acme/quote',
  };
  const web = {
    name: 'octo/web',
    path: '/srv/mirrors/octo/web.git',
    url: 'git@github.com:octo/web.git',
  };

  test("matches a module that is, or sits under, the module path a mirror's own go.mod declares, and nothing that only shares its name", () => {
    expect(
      mirroredModules(
        [
          'github.com/pkg/errors',
          'github.com/acme/quote',
          'github.com/acme/quote',
          'github.com/acme/quote/v2',
          'github.com/acme/quote/sub/pkg',
          'github.com/acme/quote-extra',
          'github.com/octo/quote',
        ],
        [errors, quote],
      ),
    ).toEqual([
      { module: 'github.com/acme/quote', mirror: '/srv/mirrors/octo/quote.git' },
      { module: 'github.com/acme/quote/v2', mirror: '/srv/mirrors/octo/quote.git' },
      { module: 'github.com/acme/quote/sub/pkg', mirror: '/srv/mirrors/octo/quote.git' },
    ]);
  });

  test('matches a mirror with no readable go.mod on its host, owner and name only', () => {
    expect(
      mirroredModules(
        [
          'github.com/octo/web',
          'github.com/octo/web/cmd',
          'github.com/acme/web',
          'gitlab.com/octo/web',
        ],
        [web],
      ),
    ).toEqual([
      { module: 'github.com/octo/web', mirror: '/srv/mirrors/octo/web.git' },
      { module: 'github.com/octo/web/cmd', mirror: '/srv/mirrors/octo/web.git' },
    ]);
  });

  test('matches no mirror when two declare the same module path', () => {
    expect(
      mirroredModules(
        ['github.com/acme/quote'],
        [quote, { ...quote, path: '/srv/mirrors/x/quote.git' }],
      ),
    ).toEqual([]);
  });
});

describe('declaredMirrors', () => {
  test("reads the module path each mirror's go.mod declares on its default branch, and none from a mirror it cannot read or a line that is not a module path", async () => {
    const asked: string[] = [];
    const git = gitRead({
      '--git-dir=/m/quote.git': 'module "github.com/acme/quote" // old owner\n',
      '--git-dir=/m/bad.git': 'module x,*,y/web\n',
      '--git-dir=/m/host.git': 'module github.com\n',
      '--git-dir=/m/web.git': null,
    });
    const read: ToolchainContext['read'] = (argv, environment) => {
      asked.push(argv.join(' '));
      return git(argv, environment);
    };
    const mirror = (name: string) => ({
      name: `octo/${name}`,
      path: `/m/${name}.git`,
      url: `https://github.com/octo/${name}`,
    });
    const logged: string[] = [];
    const logger = {
      log: (level: string, message: string) => {
        logged.push(`${level} ${message}`);
      },
    };
    expect(
      await declaredMirrors(
        [mirror('quote'), mirror('bad'), mirror('host'), mirror('web'), mirror('gone')],
        read,
        logger,
      ),
    ).toEqual([
      { ...mirror('quote'), module: 'github.com/acme/quote' },
      mirror('bad'),
      mirror('host'),
      mirror('web'),
      { ...mirror('gone'), unread: true },
    ]);
    expect(asked.slice(0, 2)).toEqual([
      'git --git-dir=/m/quote.git ls-tree --name-only HEAD go.mod',
      'git --git-dir=/m/quote.git show HEAD:go.mod',
    ]);
    expect(logged).toEqual([]);
  });

  test('warns when two mirrors declare the same module path, which then comes from neither', async () => {
    const read: ToolchainContext['read'] = () =>
      Promise.resolve(ok('module github.com/acme/quote\n'));
    const logged: string[] = [];
    const logger = {
      log: (level: string, message: string) => {
        logged.push(`${level} ${message}`);
      },
    };
    const mirror = (name: string) => ({
      name: `${name}/quote`,
      path: `/m/${name}.git`,
      url: `https://github.com/${name}/quote`,
    });
    await declaredMirrors([mirror('octo'), mirror('other')], read, logger);
    expect(logged).toEqual(['warn workspace mirrors declare the same go module']);
  });
});

describe('freshMirrors', () => {
  /**
   * Counts the reads of one mirror over a fake clock.
   * @param texts What git finds for the mirror, as gitRead takes it.
   * @returns The read count, and an ask at a given time that answers the mirror's module path.
   */
  const watched = (texts: () => Readonly<Record<string, string | null>>) => {
    let clock = 0;
    const seen = { reads: 0 };
    const read: ToolchainContext['read'] = (argv, environment) => {
      if (argv[2] === 'ls-tree') seen.reads += 1;
      return gitRead(texts())(argv, environment);
    };
    const mirrors = freshMirrors(
      [{ name: 'octo/quote', path: '/m/quote.git', url: 'https://github.com/octo/quote' }],
      { read, logger: { log: () => undefined }, now: () => clock },
    );
    const at = async (time: number) => {
      clock = time;
      return (await mirrors())[0]?.module;
    };
    return { seen, at };
  };

  test('reads a mirror not cloned yet again after 30 seconds', async () => {
    let cloned = false;
    const { seen, at } = watched(() =>
      cloned ? { '--git-dir=/m/quote.git': 'module github.com/acme/quote\n' } : {},
    );
    expect(await at(0)).toBeUndefined();
    expect(await at(29_000)).toBeUndefined();
    cloned = true;
    expect(await at(31_000)).toBe('github.com/acme/quote');
    expect(await at(500_000)).toBe('github.com/acme/quote');
    expect(seen.reads).toBe(2);
    await at(700_000);
    expect(seen.reads).toBe(3);
  });

  test('keeps a cloned mirror with no go.mod for 10 minutes, as a definite answer', async () => {
    const { seen, at } = watched(() => ({ '--git-dir=/m/quote.git': null }));
    expect(await at(0)).toBeUndefined();
    expect(await at(500_000)).toBeUndefined();
    expect(seen.reads).toBe(1);
    await at(700_000);
    expect(seen.reads).toBe(2);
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
