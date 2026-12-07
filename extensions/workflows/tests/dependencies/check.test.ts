import { err, ok, type Fetcher, type ProviderError } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { unresolvedDependencies } from '../../src/dependencies/check';
import type { TreeFacts } from '../../src/shared/ports';
import { recorded } from '../fixtures/registries';
import { unexpected } from '../shared/world';

/** A signal no test fires. */
const signal = new AbortController().signal;

/** The run's checkout. */
const slot = { path: '/slots/run', base: 'a'.repeat(40) };

/**
 * Builds the diff of a requirements file whose second line the change turns from one line into another.
 * @param before The line before.
 * @param after The line after.
 * @returns The diff.
 */
function requirementsDiff(before: string, after: string): string {
  return [
    'diff --git a/requirements.txt b/requirements.txt',
    '--- a/requirements.txt',
    '+++ b/requirements.txt',
    '@@ -1,2 +1,2 @@',
    ' numpy==2.1.0',
    `-${before}`,
    `+${after}`,
  ].join('\n');
}

/**
 * Builds the tree facts of a diff.
 * @param text The diff.
 * @returns The facts.
 */
function treeOf(text: string): TreeFacts {
  const fingerprint = { kind: 'computed', value: 'tree' } as const;
  return { recorded: [], changed: [], diffLines: 2, fingerprint, text, hunks: [] };
}

/**
 * Builds a diff that adds the given lines to the end of one file.
 * @param path The file.
 * @param lines The lines added.
 * @returns The diff.
 */
function addedTo(path: string, lines: readonly string[]): string {
  const header = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  return [...header, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join(
    '\n',
  );
}

/**
 * Builds the check's ports over a checkout's files and a diff, and a registry that answers each address with its status and body.
 * @param files The checkout's files by path; any other reads as absent.
 * @param diff The change's diff against the base, or by base commit.
 * @param answers The registry's answers by address.
 * @param links The paths that cannot be read, as a link the checkout's reader refuses.
 * @returns The ports, the addresses asked and the failures heard as not judged.
 */
function portsOver(
  files: Readonly<Record<string, string>>,
  diff: string | ReadonlyMap<string, string>,
  answers: ReadonlyMap<string, (signal: AbortSignal | undefined) => Promise<Response>>,
  links: ReadonlySet<string> = new Set(),
) {
  const asked: string[] = [];
  const heard: ProviderError[] = [];
  const registry: Fetcher = async (url, init) => {
    asked.push(url);
    const answer = answers.get(url);
    if (answer === undefined) throw new Error(`no answer for ${url}`);
    return answer(init?.signal ?? undefined);
  };
  const ports = {
    tree: async (at: { readonly base: string }) =>
      ok(treeOf(typeof diff === 'string' ? diff : (diff.get(at.base) ?? ''))),
    read: async (_slot: unknown, path: string) => {
      if (links.has(path)) return err(unexpected);
      const text = files[path];
      return ok(text === undefined ? null : new TextEncoder().encode(text));
    },
    registry,
    unread: (failure: ProviderError) => {
      heard.push(failure);
    },
  };
  return { ports, asked, heard };
}

/**
 * Builds the check's ports over one requirements file and a registry that answers each address with its status and body.
 * @param line The requirement the change writes on the file's second line.
 * @param answers The registry's answers by address.
 * @returns The ports and the addresses asked.
 */
function portsFor(line: string, answers: ReadonlyMap<string, () => Promise<Response>>) {
  const files = { 'requirements.txt': `numpy==2.1.0\n${line}\n` };
  return portsOver(files, requirementsDiff('av==19.0.2', line), answers);
}

/** The address PyPI lists av's releases at. */
const avAddress = 'https://pypi.org/simple/av/';

/**
 * Answers with av's releases as PyPI listed them when 19.0.2 was the newest.
 * @returns The answers by address.
 */
function avListed(): ReadonlyMap<string, () => Promise<Response>> {
  return new Map([[avAddress, async () => new Response(await recorded('pypi.json'))]]);
}

describe('unresolvedDependencies', () => {
  test('refuses av>19.0.2, since no release of av is newer, naming the package, the specifier and the newest release', async () => {
    const { ports } = portsFor('av>19.0.2', avListed());
    const found = await unresolvedDependencies(ports, slot, signal);
    if (!found.ok || found.value === undefined) throw new Error('av>19.0.2 was not refused');
    expect(found.value.code).toBe('error_dependency_unresolved');
    expect(found.value.message).toContain('av >19.0.2');
    expect(found.value.message).toContain('PyPI');
    expect(found.value.message).toContain('19.0.2.');
  });

  test('takes a version that exists, and a range a release satisfies', async () => {
    for (const line of ['av==19.0.2', 'av>=19.0', 'av~=18.1']) {
      const { ports, asked } = portsFor(line, avListed());
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(asked).toEqual([avAddress]);
    }
  });

  test('refuses a withdrawn release a range would pick, and a version that never existed', async () => {
    for (const line of ['av>19.0.0,<19.0.2', 'av==19.0.9']) {
      const { ports } = portsFor(line, avListed());
      const found = await unresolvedDependencies(ports, slot, signal);
      expect(found.ok && found.value?.code).toBe('error_dependency_unresolved');
    }
  });

  test('does not judge a package its registry does not know, which may come from a private one', async () => {
    const answers = new Map([[avAddress, async () => new Response('', { status: 404 })]]);
    const { ports } = portsFor('av>19.0.2', answers);
    expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test('fails as temporary while the registry cannot answer, never judging the change either way', async () => {
    const answers = new Map([[avAddress, async () => new Response('', { status: 503 })]]);
    const { ports } = portsFor('av>19.0.2', answers);
    const found = await unresolvedDependencies(ports, slot, signal);
    if (found.ok) throw new Error('an outage was taken as an answer');
    expect(found.error).toMatchObject({ code: 'error_registry_unavailable', retry: 'temporary' });
  });

  test('asks nothing when no manifest changed, and passes on a failure to read the change', async () => {
    const { ports, asked } = portsFor('av>19.0.2', new Map());
    const quiet = {
      ...ports,
      tree: async () => ok(treeOf('diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n+x')),
    };
    expect(await unresolvedDependencies(quiet, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(asked).toEqual([]);
    const broken = { ...ports, tree: async () => err(unexpected) };
    expect(await unresolvedDependencies(broken, slot, signal)).toEqual(err(unexpected));
  });

  test('falls back to a pre-release when no final release matches, as pip and uv do', async () => {
    const listing = JSON.stringify({
      versions: ['0.2.0a1'],
      files: [{ filename: 'somepkg-0.2.0a1.tar.gz', yanked: false }],
    });
    const answers = new Map([
      ['https://pypi.org/simple/somepkg/', async () => new Response(listing)],
    ]);
    for (const line of ['somepkg', 'somepkg>=0.1']) {
      const { ports } = portsOver(
        { 'requirements.txt': line },
        addedTo('requirements.txt', [line]),
        answers,
      );
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
    }
    const line = 'somepkg>=0.3';
    const { ports } = portsOver(
      { 'requirements.txt': line },
      addedTo('requirements.txt', [line]),
      answers,
    );
    const found = await unresolvedDependencies(ports, slot, signal);
    expect(found.ok && found.value?.code).toBe('error_dependency_unresolved');
  });

  test('asks the Go module proxy about a tagged version its cached list does not show yet, and refuses it only when the proxy does not know it', async () => {
    const list = 'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/list';
    const info = 'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.7.0.info';
    const lines = ['require github.com/BurntSushi/toml v1.7.0'];
    const files = { 'go.mod': ['module example.com/app', '', ...lines].join('\n') };
    const diff = addedTo('go.mod', ['module example.com/app', '', ...lines]);
    const fresh = JSON.stringify({ Version: 'v1.7.0', Time: '2026-12-01T00:00:00Z' });
    const known = new Map([
      [list, async () => new Response(await recorded('go.txt'))],
      [info, async () => new Response(fresh)],
    ]);
    expect(await unresolvedDependencies(portsOver(files, diff, known).ports, slot, signal)).toEqual(
      {
        ok: true,
        value: undefined,
      },
    );
    const unknown = new Map([
      [list, async () => new Response(await recorded('go.txt'))],
      [info, async () => new Response('not found', { status: 404 })],
    ]);
    const found = await unresolvedDependencies(portsOver(files, diff, unknown).ports, slot, signal);
    expect(found.ok && found.value?.code).toBe('error_dependency_unresolved');
  });

  test('asks at most four registries at once, and every one of them', async () => {
    const names = ['a-one', 'a-two', 'a-three', 'a-four', 'a-five', 'a-six'];
    const lines = [
      '{',
      '  "dependencies": {',
      ...names.map((name) => `    "${name}": "1.0.0",`),
      '  }',
      '}',
    ];
    let open = 0;
    let most = 0;
    const answers = new Map(
      names.map((name) => [
        `https://registry.npmjs.org/${name}`,
        async () => {
          open += 1;
          most = Math.max(most, open);
          await Bun.sleep(5);
          open -= 1;
          return new Response(JSON.stringify({ versions: { '1.0.0': {} } }));
        },
      ]),
    );
    const { ports, asked } = portsOver(
      { 'package.json': lines.join('\n') },
      addedTo('package.json', lines),
      answers,
    );
    expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(asked.toSorted()).toEqual([...answers.keys()].toSorted());
    expect(most).toBe(4);
  });

  test('stops the other calls at the first failure, and waits for each to end before it fails', async () => {
    const names = ['a-one', 'a-two', 'a-three'];
    const lines = [
      '{',
      '  "dependencies": {',
      ...names.map((name) => `    "${name}": "1.0.0",`),
      '  }',
      '}',
    ];
    const ended: string[] = [];
    const hanging = (name: string) => async (stop: AbortSignal | undefined) =>
      new Promise<Response>((_resolve, reject) => {
        stop?.addEventListener('abort', () => {
          ended.push(name);
          reject(new Error('aborted'));
        });
      });
    const answers = new Map([
      ['https://registry.npmjs.org/a-one', hanging('a-one')],
      ['https://registry.npmjs.org/a-two', hanging('a-two')],
      ['https://registry.npmjs.org/a-three', async () => new Response('', { status: 503 })],
    ]);
    const { ports } = portsOver(
      { 'package.json': lines.join('\n') },
      addedTo('package.json', lines),
      answers,
    );
    const found = await unresolvedDependencies(ports, slot, signal);
    if (found.ok) throw new Error('an outage was taken as an answer');
    expect(found.error).toMatchObject({ code: 'error_registry_unavailable', retry: 'temporary' });
    expect(ended.toSorted()).toEqual(['a-one', 'a-two']);
  });

  test('fails as temporary when the calls are stopped from outside before they end', async () => {
    const stop = new AbortController();
    const answers = new Map([
      [
        avAddress,
        async (signal: AbortSignal | undefined) => {
          stop.abort();
          return new Promise<Response>((_resolve, reject) => {
            if (signal?.aborted === true) reject(new Error('aborted'));
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
      ],
    ]);
    const { ports } = portsOver(
      { 'requirements.txt': 'av>19.0.2' },
      addedTo('requirements.txt', ['av>19.0.2']),
      answers,
    );
    const found = await unresolvedDependencies(ports, slot, stop.signal);
    if (found.ok) throw new Error('a stopped check was taken as an answer');
    expect(found.error).toMatchObject({
      code: 'error_dependency_check_stopped',
      retry: 'temporary',
    });
  });

  test('judges no package whose ecosystem the checkout points at another registry or source', async () => {
    const npm = ['{', '  "dependencies": {', '    "is-number": "^99.0.0"', '  }', '}'];
    const cases: readonly (readonly [Record<string, string>, string])[] = [
      [
        { 'web/package.json': npm.join('\n'), 'web/.npmrc': 'registry=https://example.com/npm/' },
        addedTo('web/package.json', npm),
      ],
      [
        { 'package.json': npm.join('\n'), '.npmrc': '@acme:registry=https://example.com/npm/' },
        addedTo('package.json', npm),
      ],
      [
        {
          'requirements.txt': 'av>19.0.2',
          'pip.conf': '[global]\nindex-url = https://example.com/simple',
        },
        addedTo('requirements.txt', ['av>19.0.2']),
      ],
      [
        {
          'api/pyproject.toml': '[project]\ndependencies = ["av>19.0.2"]',
          'uv.toml': '[[index]]\nurl = "https://example.com/simple"',
        },
        addedTo('api/pyproject.toml', ['[project]', 'dependencies = ["av>19.0.2"]']),
      ],
      [
        {
          'Cargo.toml': '[dependencies]\ncfg-if = "9"',
          '.cargo/config.toml': '[source.crates-io]\nreplace-with = "vendored"',
        },
        addedTo('Cargo.toml', ['[dependencies]', 'cfg-if = "9"']),
      ],
      [
        {
          'go.mod': 'require github.com/BurntSushi/toml v9.0.0',
          'go.work': 'go 1.23\nreplace github.com/BurntSushi/toml => ./toml',
        },
        addedTo('go.mod', ['require github.com/BurntSushi/toml v9.0.0']),
      ],
    ];
    for (const [files, diff] of cases) {
      const { ports, asked } = portsOver(files, diff, new Map());
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(asked).toEqual([]);
    }
  });

  test('judges only the lines added since a commit as well as against the base, when given one', async () => {
    const pull = 'b'.repeat(40);
    const files = { 'requirements.txt': 'numpy==2.1.0\nav>19.0.2\n' };
    const whole = requirementsDiff('av==19.0.2', 'av>19.0.2');
    const untouched = new Map([
      [slot.base, whole],
      [pull, ''],
    ]);
    const { ports, asked } = portsOver(files, untouched, avListed());
    expect(await unresolvedDependencies(ports, slot, signal, pull)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(asked).toEqual([]);
    const touched = new Map([
      [slot.base, whole],
      [pull, whole],
    ]);
    const again = await unresolvedDependencies(
      portsOver(files, touched, avListed()).ports,
      slot,
      signal,
      pull,
    );
    expect(again.ok && again.value?.code).toBe('error_dependency_unresolved');
  });

  test('skips a manifest whose settings file cannot be read, such as a link, and reads nothing from a manifest that cannot be read', async () => {
    const cargo = ['[dependencies]', 'cfg-if = "1"'];
    const linkedSettings = portsOver(
      { 'Cargo.toml': cargo.join('\n'), '.cargo/config.toml': '[build]\njobs = 2' },
      addedTo('Cargo.toml', cargo),
      new Map(),
      new Set(['.cargo/config']),
    );
    expect(await unresolvedDependencies(linkedSettings.ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(linkedSettings.asked).toEqual([]);
    const npm = ['{', '  "dependencies": {', '    "is-number": "^99.0.0"', '  }', '}'];
    const linkedManifest = portsOver(
      {},
      addedTo('packages/x/package.json', npm),
      new Map(),
      new Set(['packages/x/package.json']),
    );
    expect(await unresolvedDependencies(linkedManifest.ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(linkedManifest.asked).toEqual([]);
  });

  test('judges nothing from a registry answer that says nothing of the releases, and hears why', async () => {
    const answers = new Map([[avAddress, async () => new Response('blocked', { status: 403 })]]);
    const { ports, heard } = portsFor('av>19.0.2', answers);
    expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(heard.map((failure) => failure.code)).toEqual(['error_registry_unexpected']);
  });

  test('still judges a package.json whose .npmrc only holds a token for the public registry', async () => {
    const npm = ['{', '  "dependencies": {', '    "is-number": "^99.0.0"', '  }', '}'];
    const files = {
      'package.json': npm.join('\n'),
      '.npmrc': '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
    };
    const answers = new Map([
      [
        'https://registry.npmjs.org/is-number',
        async () => new Response(await recorded('npm.json')),
      ],
    ]);
    const found = await unresolvedDependencies(
      portsOver(files, addedTo('package.json', npm), answers).ports,
      slot,
      signal,
    );
    expect(found.ok && found.value?.code).toBe('error_dependency_unresolved');
  });

  test('reads settings in every folder from the manifest up to the root, and yarn 1 settings too', async () => {
    const project = ['[project]', 'dependencies = ["av>19.0.2"]'];
    const npm = ['{', '  "dependencies": {', '    "is-number": "^99.0.0"', '  }', '}'];
    const cases: readonly (readonly [Record<string, string>, string])[] = [
      [
        {
          'services/api/pyproject.toml': project.join('\n'),
          'services/uv.toml': '[[index]]\nurl = "https://example.com/simple"',
        },
        addedTo('services/api/pyproject.toml', project),
      ],
      [
        { 'web/package.json': npm.join('\n'), '.yarnrc': 'registry "https://example.com/npm/"' },
        addedTo('web/package.json', npm),
      ],
    ];
    for (const [files, diff] of cases) {
      const { ports, asked } = portsOver(files, diff, new Map());
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(asked).toEqual([]);
    }
  });

  test('skips a module the go.work uses from the checkout, such as a sub-module bumped in lockstep before its tag', async () => {
    const lines = ['module github.com/acme/repo', '', 'require github.com/acme/repo/sub v1.5.0'];
    const files = {
      'go.mod': lines.join('\n'),
      'go.work': 'go 1.23\n\nuse (\n\t.\n\t./sub\n)',
      'sub/go.mod': 'module github.com/acme/repo/sub\n\ngo 1.23',
    };
    const { ports, asked } = portsOver(files, addedTo('go.mod', lines), new Map());
    expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(asked).toEqual([]);
  });

  test("leaves a Go version unjudged when the proxy's facts about it say nothing, never refusing a tag its cached list misses", async () => {
    const list = 'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/list';
    const info = 'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.7.0.info';
    const lines = ['require github.com/BurntSushi/toml v1.7.0'];
    for (const answer of [
      () => new Response('blocked', { status: 403 }),
      () => new Response('<html>'),
    ]) {
      const answers = new Map([
        [list, async () => new Response(await recorded('go.txt'))],
        [info, async () => answer()],
      ]);
      const { ports, heard } = portsOver(
        { 'go.mod': lines.join('\n') },
        addedTo('go.mod', lines),
        answers,
      );
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(heard).toHaveLength(1);
    }
  });
});
