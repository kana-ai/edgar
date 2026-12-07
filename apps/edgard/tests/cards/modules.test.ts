import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goModuleServer, type GoModuleContext } from '../../src/cards/modules';
import { goModCache } from '../../src/cards/toolchains';

const root = await mkdtemp(join(tmpdir(), 'edgar-modules-'));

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
): { readonly serve: (path: string) => Promise<Response>; readonly asked: Asked } {
  const asked: Asked = { commands: [], urls: [], logged: [] };
  const context: GoModuleContext = {
    cacheRoot,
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
  return { serve: goModuleServer(context), asked };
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
    const cacheRoot = await cacheWith('limit', ['1.25.4']);
    const gates: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const serve = goModuleServer({
      cacheRoot,
      logger: { log: () => undefined },
      upstream: () => Promise.resolve(new Response('')),
      read: async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
        running -= 1;
        return ok('');
      },
    });
    const replies = [1, 2, 3, 4, 5, 6].map((minor) =>
      serve(`go/example.com/m/@v/v1.${minor}.0.info`),
    );
    await Bun.sleep(5);
    expect(gates).toHaveLength(4);
    for (let round = 0; round < 6 && gates.length > 0; round += 1) {
      for (const open of gates.splice(0)) open();
      await Bun.sleep(5);
    }
    expect([(await Promise.all(replies)).map((reply) => reply.status), most]).toEqual([
      [404, 404, 404, 404, 404, 404],
      4,
    ]);
  });

  test('answers not found with go’s own reason when the host cannot fetch the version, so go says why', async () => {
    const cacheRoot = await cacheWith('missing', ['1.25.4']);
    const reason = 'it exited 1: go: example.com/private@v1.0.0: 404 Not Found';
    const { serve, asked } = serverWith(cacheRoot, err(reason));
    const reply = await serve('go/example.com/private/@v/v1.0.0.info');
    const text = await reply.text();
    expect([
      reply.status,
      text.startsWith('error_go_module_not_fetched: '),
      text.includes(reason),
    ]).toEqual([404, true, true]);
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

  test.each(['go/github.com/!burnt!sushi/toml/@v/list', 'go/github.com/!burnt!sushi/toml/@latest'])(
    'relays the version query %p to the Go proxy only',
    async (path) => {
      const cacheRoot = await cacheWith(`query-${path.length}`, ['1.25.4']);
      const { serve, asked } = serverWith(cacheRoot);
      const reply = await serve(path);
      expect([reply.status, await reply.text(), asked.commands]).toEqual([
        200,
        'v1.20.1\nv1.20.2\n',
        [],
      ]);
      expect(asked.urls).toEqual([`https://proxy.golang.org/${path.slice('go/'.length)}`]);
    },
  );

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
    'go/github.com/!burnt!sushi/toml/@v/master.info',
    'go/github.com/!burnt!sushi/toml/@v/v1.5.0.tar',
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
