import { describe, expect, test } from 'bun:test';
import { changedRequirements, isManifest } from '../../src/dependencies/manifests';

/**
 * Reads the requirements of a manifest whose every line the change added.
 * @param path The manifest's path.
 * @param lines Its lines.
 * @returns The requirements.
 */
function allAdded(path: string, lines: readonly string[]) {
  const added = new Set(lines.map((_line, index) => index + 1));
  return changedRequirements(path, lines.join('\n'), added);
}

describe('changedRequirements', () => {
  test('reads only the added lines of a requirements file, with every PEP 440 operator', () => {
    const lines = [
      'numpy==2.1.0',
      'av>19.0.2',
      'Pillow >= 11.0, < 12  # images',
      'requests~=2.32.0 ; python_version >= "3.9"',
      'uvicorn[standard]!=0.30.0',
      'typing_extensions',
      '-r base.txt',
      '--hash=sha256:abc',
      'mylib @ https://example.com/mylib.zip',
      'six===1.16.0 \\',
    ];
    const added = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const found = changedRequirements('services/api/requirements-dev.txt', lines.join('\n'), added);
    expect(found).toEqual([
      { ecosystem: 'python', name: 'av', specifier: '>19.0.2' },
      { ecosystem: 'python', name: 'pillow', specifier: '>=11.0,<12' },
      { ecosystem: 'python', name: 'requests', specifier: '~=2.32.0' },
      { ecosystem: 'python', name: 'uvicorn', specifier: '!=0.30.0' },
      { ecosystem: 'python', name: 'typing-extensions', specifier: '' },
      { ecosystem: 'python', name: 'six', specifier: '===1.16.0' },
    ]);
  });

  test("reads a Python project file's dependency arrays and Poetry tables, never its own version", () => {
    const found = allAdded('pyproject.toml', [
      '[project]',
      'name = "app"',
      'version = "1.0.0"',
      'dependencies = [',
      '  "av>19.0.2",',
      '  "numpy==2.1.0",',
      ']',
      'keywords = ["video"]',
      '[project.optional-dependencies]',
      'test = ["pytest>=8"]',
      '[build-system]',
      'requires = ["hatchling"]',
      '[tool.poetry.dependencies]',
      'python = "^3.11"',
      'httpx = "^0.27.0"',
      'rich = { version = "~13.7", optional = true }',
      'local = { path = "../local" }',
    ]);
    expect(found).toEqual([
      { ecosystem: 'python', name: 'av', specifier: '>19.0.2' },
      { ecosystem: 'python', name: 'numpy', specifier: '==2.1.0' },
      { ecosystem: 'python', name: 'pytest', specifier: '>=8' },
      { ecosystem: 'python', name: 'hatchling', specifier: '' },
      { ecosystem: 'python', name: 'httpx', specifier: '>=0.27.0,<0.28' },
      { ecosystem: 'python', name: 'rich', specifier: '>=13.7,<13.8' },
    ]);
  });

  test("reads a package.json's dependency sections only, with aliases, and leaves out paths, tags and the workspace", () => {
    const found = allAdded('web/package.json', [
      '{',
      '  "name": "web",',
      '  "version": "1.0.0",',
      '  "scripts": { "test": "bun test" },',
      '  "dependencies": {',
      '    "is-number": "^7.0.0",',
      '    "@scope/tool": "~1.2.0",',
      '    "old": "npm:is-number@7.0.0",',
      '    "next-tag": "latest",',
      '    "shared": "workspace:*",',
      '    "local": "file:../local",',
      '    "forked": "github:octo/forked"',
      '  },',
      '  "devDependencies": {}',
      '}',
    ]);
    expect(found).toEqual([
      { ecosystem: 'node', name: 'is-number', specifier: '^7.0.0' },
      { ecosystem: 'node', name: '@scope/tool', specifier: '~1.2.0' },
      { ecosystem: 'node', name: 'is-number', specifier: '7.0.0' },
    ]);
  });

  test('reads a go.mod requirement at its exact version, a pseudo-version included, and leaves out a replaced module', () => {
    const found = allAdded('go.mod', [
      'module example.com/app',
      '',
      'go 1.23',
      '',
      'require github.com/BurntSushi/toml v1.4.0',
      'require (',
      '\tgopkg.in/check.v1 v0.0.0-20161208181325-20d25e280405 // indirect',
      '\texample.com/local v1.0.0',
      '\t// v9 is not ready',
      ')',
      'replace example.com/local => ../local',
    ]);
    expect(found).toEqual([
      { ecosystem: 'go', name: 'github.com/BurntSushi/toml', specifier: 'v1.4.0' },
      {
        ecosystem: 'go',
        name: 'gopkg.in/check.v1',
        specifier: 'v0.0.0-20161208181325-20d25e280405',
      },
    ]);
  });

  test("reads a Cargo.toml's dependency tables with their ranges, renames and own tables, and leaves out paths, git and other registries", () => {
    const found = allAdded('crates/core/Cargo.toml', [
      '[package]',
      'name = "core"',
      'version = "0.1.0"',
      '[dependencies]',
      'cfg-if = "1.0"',
      'serde = { version = ">=1.0.200, <2", features = ["derive"] }',
      'renamed = { version = "0.1", package = "cfg-if" }',
      'local = { path = "../local" }',
      'forked = { git = "https://example.com/forked" }',
      'private = { version = "1", registry = "acme" }',
      'tokio.workspace = true',
      "[target.'cfg(unix)'.dev-dependencies]",
      'libc = "=0.2.150"',
      '[dependencies.itoa]',
      'version = "~1.0"',
    ]);
    expect(found).toEqual([
      { ecosystem: 'rust', name: 'cfg-if', specifier: '1.0' },
      { ecosystem: 'rust', name: 'serde', specifier: '>=1.0.200, <2' },
      { ecosystem: 'rust', name: 'cfg-if', specifier: '0.1' },
      { ecosystem: 'rust', name: 'libc', specifier: '=0.2.150' },
      { ecosystem: 'rust', name: 'itoa', specifier: '~1.0' },
    ]);
  });

  test('skips a Cargo dependency from a path or git even when it also names a version, inline or in its own table, and reads the package its own table renames', () => {
    const found = allAdded('Cargo.toml', [
      '[dependencies]',
      'mine = { path = "../mine", version = "0.4.0" }',
      'foo = { git = "https://example.com/foo", version = "0.4.0" }',
      'shared = { workspace = true }',
      '[dependencies.own]',
      'path = "../own"',
      'version = "0.4.0"',
      '[dependencies.gitted]',
      'version = "0.4.0"',
      'git = "https://example.com/gitted"',
      '[dependencies.foo]',
      'version = "0.4.0"',
      'package = "bar"',
    ]);
    expect(found).toEqual([{ ecosystem: 'rust', name: 'bar', specifier: '0.4.0' }]);
  });

  test('judges an own Cargo table by every line of it, its path or git written before the change', () => {
    const lines = ['[dependencies.own]', 'path = "../own"', 'version = "0.4.0"'];
    expect(changedRequirements('Cargo.toml', lines.join('\n'), new Set([3]))).toEqual([]);
  });

  test('skips a crate the Cargo.toml patches or replaces, inline or in its own table', () => {
    const found = allAdded('Cargo.toml', [
      '[dependencies]',
      'patched = "0.4.0"',
      'ownpatch = "1.0"',
      'replaced = "1.0"',
      'kept = "1.0"',
      '[patch.crates-io]',
      'patched = { git = "https://example.com/patched" }',
      '[patch.crates-io.ownpatch]',
      'path = "../ownpatch"',
      '[replace]',
      '"replaced:1.0.0" = { git = "https://example.com/replaced" }',
    ]);
    expect(found).toEqual([{ ecosystem: 'rust', name: 'kept', specifier: '1.0' }]);
  });

  test('skips a requirements file that names another index or a folder of files, wherever the line is', () => {
    for (const option of [
      '-i https://example.com/simple',
      '--index-url=https://example.com/simple',
      '--extra-index-url https://example.com/simple',
      '--find-links ./wheels',
      '-f ./wheels',
      '--no-index',
    ]) {
      const text = [option, 'numpy==2.1.0', 'av>19.0.2'].join('\n');
      expect(changedRequirements('requirements.txt', text, new Set([3]))).toEqual([]);
    }
  });

  test('skips a Poetry entry from another source, and every name uv takes from elsewhere', () => {
    const found = allAdded('pyproject.toml', [
      '[project]',
      'dependencies = ["av>19.0.2", "numpy==2.1.0"]',
      '[tool.uv.sources]',
      'av = { index = "acme" }',
      '[tool.poetry.dependencies]',
      'acme = { version = "^1.0", source = "acme" }',
      'httpx = "^0.27.0"',
    ]);
    expect(found).toEqual([
      { ecosystem: 'python', name: 'numpy', specifier: '==2.1.0' },
      { ecosystem: 'python', name: 'httpx', specifier: '>=0.27.0,<0.28' },
    ]);
  });

  test('skips every requirement of a Python project file whose packages may come from another index, and keeps those only an explicit index serves aside', () => {
    const lines = ['[project]', 'dependencies = ["av>19.0.2"]'];
    for (const source of [
      ['[[tool.poetry.source]]', 'name = "acme"', 'url = "https://example.com/simple"'],
      ['[[tool.poetry.source]]', 'name = "acme"', 'priority = "supplemental"'],
      ['[[tool.uv.index]]', 'name = "acme"', 'url = "https://example.com/simple"'],
      ['[tool.uv]', 'extra-index-url = ["https://example.com/simple"]'],
      ['[[tool.pdm.source]]', 'name = "acme"', 'url = "https://example.com/simple"'],
    ])
      expect(allAdded('pyproject.toml', [...lines, ...source])).toEqual([]);
    for (const source of [
      ['[[tool.poetry.source]]', 'name = "acme"', 'priority = "explicit"'],
      ['[[tool.uv.index]]', 'name = "acme"', 'explicit = true'],
    ])
      expect(allAdded('pyproject.toml', [...lines, ...source])).toEqual([
        { ecosystem: 'python', name: 'av', specifier: '>19.0.2' },
      ]);
  });

  test('reads no requirement from a dependency group that includes another group', () => {
    const found = allAdded('pyproject.toml', [
      '[dependency-groups]',
      'dev = ["pytest>=8", {include-group = "lint"}]',
    ]);
    expect(found).toEqual([{ ecosystem: 'python', name: 'pytest', specifier: '>=8' }]);
  });

  test('reads nothing from a lockfile or any other file', () => {
    expect(isManifest('uv.lock')).toBe(false);
    expect(isManifest('package-lock.json')).toBe(false);
    expect(isManifest('go.sum')).toBe(false);
    expect(isManifest('Cargo.lock')).toBe(false);
    expect(allAdded('README.md', ['av>19.0.2'])).toEqual([]);
  });
});
