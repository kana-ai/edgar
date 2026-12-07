import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModuleCall } from '@edgar/runtime';
import { goModuleServer, type GoModuleContext } from '../../src/cards/modules';
import { goModCache } from '../../src/cards/toolchains';

const root = await mkdtemp(join(tmpdir(), 'edgar-modules-'));

/** The workspace's mirrors: one whose go.mod declares the private module github.com/acme/go-lancedb, under the owner it had before. */
const mirrors = () =>
  Promise.resolve([
    {
      name: 'octo/go-lancedb',
      path: '/srv/mirrors/octo/go-lancedb.git',
      url: 'https://github.com/octo/go-lancedb',
      module: 'github.com/acme/go-lancedb',
    },
  ]);

/**
 * Builds the call of one session's request, open until its signal aborts.
 * @param sessionId The session.
 * @param signal Aborts when the client goes away.
 * @returns The call.
 */
function callOf(sessionId = 's1', signal: AbortSignal = new AbortController().signal): ModuleCall {
  return { sessionId, signal };
}

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Writes a file, making its folder.
 * @param path The file.
 * @param text What it holds.
 * @returns Once written.
 */
async function file(path: string, text: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
  await chmod(path, 0o755);
}

/**
 * Makes a toolchain cache holding the given go versions, installed the way mise installs them.
 * @param name The cache's name.
 * @param versions The go versions.
 * @returns The cache.
 */
async function cacheWith(name: string, versions: readonly string[]): Promise<string> {
  const cacheRoot = join(root, name);
  await mkdir(cacheRoot, { recursive: true });
  for (const version of versions)
    await file(join(cacheRoot, 'mise', 'data', 'installs', 'go', version, 'bin', 'go'), '');
  return cacheRoot;
}

/** What a test server was asked. */
interface Asked {
  readonly commands: {
    readonly argv: readonly string[];
    readonly environment: Readonly<Record<string, string>>;
  }[];
  readonly urls: string[];
  readonly logged: string[];
}

/**
 * Builds a module server over a fake host go, which writes the module's files into the cache as go does, and a fake upstream.
 * @param cacheRoot The toolchain cache.
 * @param fetched What the fake go answers.
 * @param upstream What the fake Go proxy answers.
 * @returns The server and what it was asked.
 */
function serverWith(
  cacheRoot: string,
  fetched: Result<string, string> = ok(''),
  upstream: () => Response = () => new Response('v1.20.1\nv1.20.2\n'),
): {
  readonly serve: (path: string, call?: ModuleCall) => Promise<Response>;
  readonly asked: Asked;
} {
  const asked: Asked = { commands: [], urls: [], logged: [] };
  const context: GoModuleContext = {
    cacheRoot,
    mirrors,
    logger: {
      log: (level, message, fields) => {
        asked.logged.push(`${level} ${message} ${String(fields?.['module'])}`);
      },
    },
    read: async (argv, environment) => {
      asked.commands.push({ argv, environment });
      const wanted = argv.at(-1) ?? '';
      const folder = join(
        goModCache(cacheRoot),
        'cache',
        'download',
        'github.com',
        '!burnt!sushi',
        'toml',
        '@v',
      );
      if (fetched.ok && wanted === 'github.com/BurntSushi/toml@v1.5.0')
        for (const extension of ['info', 'mod', 'zip'])
          await file(join(folder, `v1.5.0.${extension}`), `the ${extension}`);
      return fetched;
    },
    upstream: (url) => {
      asked.urls.push(url);
      return Promise.resolve(upstream());
    },
  };
  const server = goModuleServer(context);
  return { serve: (path, call = callOf()) => server(path, call), asked };
}

/**
 * Builds a module server whose host fetches each wait until the test opens them.
 * @param name The cache's name.
 * @param waitMilliseconds How long a request waits for its fetch.
 * @returns The server, the fetches started and waiting, the most at once, and a drain that opens every fetch until none is left.
 */
async function gatedServer(name: string, waitMilliseconds = 60_000) {
  const cacheRoot = await cacheWith(name, ['1.25.4']);
  const gates: (() => void)[] = [];
  const started: string[] = [];
  let running = 0;
  let most = 0;
  const serve = goModuleServer({
    cacheRoot,
    mirrors,
    waitMilliseconds,
    logger: { log: () => undefined },
    upstream: () => Promise.resolve(new Response('')),
    read: async (argv) => {
      started.push(argv.at(-1) ?? '');
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => {
        gates.push(resolve);
      });
      running -= 1;
      return ok('');
    },
  });
  const drain = async () => {
    for (let idle = 0; idle < 10; idle = gates.length === 0 ? idle + 1 : 0) {
      for (const open of gates.splice(0)) open();
      await Bun.sleep(2);
    }
  };
  return { serve, gates, started, drain, most: () => most };
}

describe('goModuleServer', () => {
  test.each([
    ['info', 'application/json'],
    ['mod', 'text/plain; charset=utf-8'],
    ['zip', 'application/zip'],
  ])(
    'fetches a module version on the host with the newest go, then serves its %p from the cache',
    async (extension, type) => {
      const cacheRoot = await cacheWith(`serve-${extension}`, ['1.9.0', '1.25.4', '1.24.2']);
      const { serve, asked } = serverWith(cacheRoot);
      const reply = await serve(`go/github.com/!burnt!sushi/toml/@v/v1.5.0.${extension}`);
      expect([reply.status, reply.headers.get('content-type'), await reply.text()]).toEqual([
        200,
        type,
        `the ${extension}`,
      ]);
      const go = join(cacheRoot, 'mise', 'data', 'installs', 'go', '1.25.4', 'bin', 'go');
      expect(asked.commands.map(({ argv }) => argv)).toEqual([
        [go, '-C', cacheRoot, 'mod', 'download', 'github.com/BurntSushi/toml@v1.5.0'],
      ]);
      expect(asked.commands[0]?.environment).toMatchObject({
        GOMODCACHE: goModCache(cacheRoot),
        GOPROXY: 'https://proxy.golang.org',
        GOSUMDB: 'sum.golang.org',
        GOWORK: 'off',
      });
      expect(asked.commands[0]?.environment['GONOSUMDB']).toBeUndefined();
      expect(asked.urls).toEqual([]);
      expect(asked.logged).toEqual(['info go module fetched github.com/BurntSushi/toml@v1.5.0']);
    },
  );

  test('fetches a version once when its files are asked for at the same time', async () => {
    const cacheRoot = await cacheWith('once', ['1.25.4']);
    const { serve, asked } = serverWith(cacheRoot);
    const replies = await Promise.all(
      ['info', 'mod'].map((extension) =>
        serve(`go/github.com/!burnt!sushi/toml/@v/v1.5.0.${extension}`),
      ),
    );
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(asked.commands).toHaveLength(1);
  });

  test('runs at most four host fetches at once and the rest in turn', async () => {
    const gated = await gatedServer('limit');
    const replies = [1, 2, 3, 4, 5, 6].map((minor) =>
      gated.serve(`go/example.com/m/@v/v1.${minor}.0.info`, callOf()),
    );
    await Bun.sleep(5);
    expect(gated.gates).toHaveLength(4);
    await gated.drain();
    expect([(await Promise.all(replies)).map((reply) => reply.status), gated.most()]).toEqual([
      [404, 404, 404, 404, 404, 404],
      4,
    ]);
  });

  test('answers busy past 64 waiting fetches, with a code go prints, and runs none of them', async () => {
    const gated = await gatedServer('queue');
    const replies = Array.from({ length: 69 }, (_, minor) =>
      gated.serve(`go/example.com/m/@v/v1.${minor}.0.info`, callOf(`s${minor}`)),
    );
    const busy = await replies[68];
    const text = (await busy?.text()) ?? '';
    expect([busy?.status, text.startsWith('error_go_module_server_busy: ')]).toEqual([503, true]);
    await gated.drain();
    await Promise.all(replies);
    expect(gated.started).toHaveLength(68);
  });

  test('drops a waiting fetch whose client went away before its turn', async () => {
    const gated = await gatedServer('gone');
    const waiting = new AbortController();
    const replies = [1, 2, 3, 4].map((minor) =>
      gated.serve(`go/example.com/m/@v/v1.${minor}.0.info`, callOf()),
    );
    const dropped = gated.serve('go/example.com/m/@v/v9.0.0.info', callOf('s1', waiting.signal));
    await Bun.sleep(5);
    waiting.abort();
    expect((await dropped).status).toBe(503);
    await gated.drain();
    await Promise.all(replies);
    expect(gated.started).not.toContain('example.com/m@v9.0.0');
  });

  test('answers too many requests once a session started 200 fetches, and still serves another session', async () => {
    const cacheRoot = await cacheWith('per-session', ['1.25.4']);
    const { serve, asked } = serverWith(cacheRoot, err('it exited 1'));
    for (let minor = 0; minor < 200; minor += 1)
      await serve(`go/example.com/m/@v/v1.${minor}.0.info`, callOf('greedy'));
    const refused = await serve('go/example.com/m/@v/v1.200.0.info', callOf('greedy'));
    const other = await serve('go/example.com/m/@v/v1.200.0.info', callOf('other'));
    expect([refused.status, (await refused.text()).split(':')[0], other.status]).toEqual([
      429,
      'error_go_module_server_busy',
      404,
    ]);
    expect(asked.commands).toHaveLength(201);
  });

  test('answers not found while a fetch outlasts the wait, and a later ask joins the same fetch', async () => {
    const gated = await gatedServer('slow', 5);
    const first = await gated.serve('go/example.com/m/@v/v1.0.0.info', callOf());
    expect([first.status, (await first.text()).includes('still fetching')]).toEqual([404, true]);
    const second = gated.serve('go/example.com/m/@v/v1.0.0.info', callOf());
    await gated.drain();
    await second;
    expect(gated.started).toEqual(['example.com/m@v1.0.0']);
  });

  test('answers not found with go’s own reason when the host cannot fetch the version, so go says why', async () => {
    const cacheRoot = await cacheWith('missing', ['1.25.4']);
    const reason = 'it exited 1: go: example.com/private@v1.0.0: 404 Not Found';
    const { serve, asked } = serverWith(cacheRoot, err(`${reason} in ${goModCache(cacheRoot)}`));
    const reply = await serve('go/example.com/private/@v/v1.0.0.info');
    const text = await reply.text();
    expect([
      reply.status,
      text.startsWith('error_go_module_not_fetched: '),
      text.includes(reason),
      text.includes(cacheRoot),
    ]).toEqual([404, true, true, false]);
    expect(asked.logged).toEqual(['info go module not fetched example.com/private@v1.0.0']);
  });

  test('answers not found when the host has no go yet', async () => {
    const cacheRoot = await cacheWith('no-go', []);
    const { serve, asked } = serverWith(cacheRoot);
    const reply = await serve('go/github.com/!burnt!sushi/toml/@v/v1.5.0.info');
    expect([reply.status, (await reply.text()).split(':')[0], asked.commands]).toEqual([
      404,
      'error_go_module_not_fetched',
      [],
    ]);
  });

  test.each([
    'go/github.com/!burnt!sushi/toml/@v/list',
    'go/github.com/!burnt!sushi/toml/@latest',
    'go/github.com/!burnt!sushi/toml/@v/master.info',
    'go/github.com/!burnt!sushi/toml/@v/0123456789ab.info',
  ])('relays the version query %p to the Go proxy only', async (path) => {
    const cacheRoot = await cacheWith(`query-${path.length}`, ['1.25.4']);
    const { serve, asked } = serverWith(cacheRoot);
    const reply = await serve(path);
    expect([reply.status, await reply.text(), asked.commands]).toEqual([
      200,
      'v1.20.1\nv1.20.2\n',
      [],
    ]);
    expect(asked.urls).toEqual([`https://proxy.golang.org/${path.slice('go/'.length)}`]);
  });

  test('passes the Go proxy not found through and turns any other answer into a bad gateway', async () => {
    const cacheRoot = await cacheWith('query-status', ['1.25.4']);
    const gone = serverWith(cacheRoot, ok(''), () => new Response('gone', { status: 410 }));
    const broken = serverWith(cacheRoot, ok(''), () => new Response('moved', { status: 302 }));
    expect([
      (await gone.serve('go/example.com/m/@v/list')).status,
      (await broken.serve('go/example.com/m/@v/list')).status,
    ]).toEqual([410, 502]);
  });

  test.each([
    'go/sumdb/sum.golang.org/supported',
    'go/github.com/!burnt!sushi/toml/@v/master.mod',
    'go/github.com/!burnt!sushi/toml/@v/v1.5.0-RC.1.info',
    'go/github.com/!burnt!sushi/toml/@v/v1.5.0.tar',
    'go/github.com/acme/go-lancedb/@v/v0.0.0-20261101000000-0123456789ab.info',
    'go/github.com/acme/go-lancedb/@v/v0.0.0-20261101000000-0123456789ab.zip',
    'go/github.com/acme/go-lancedb/@v/list',
    'go/github.com/acme/go-lancedb/@latest',
    'go/github.com/../../etc/@v/v1.0.0.zip',
    'go/-x.example.com/m/@v/v1.0.0.info',
    'go/localhost/m/@v/v1.0.0.info',
    'go/github.com/BurntSushi/toml/@v/v1.5.0.info',
    'npm/left-pad',
  ])('answers not found to %p and runs and asks nothing', async (path) => {
    const cacheRoot = await cacheWith(`refused-${path.length}`, ['1.25.4']);
    const { serve, asked } = serverWith(cacheRoot);
    expect([(await serve(path)).status, asked.commands, asked.urls]).toEqual([404, [], []]);
  });
});
