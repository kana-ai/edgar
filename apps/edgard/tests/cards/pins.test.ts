import { describe, expect, test } from 'bun:test';
import { commandPrograms, wantedTools } from '../../src/cards/pins';

const nothing = new Map<string, string>();

/**
 * Tells that no program is found without Edgar.
 * @returns False.
 */
function absent(): boolean {
  return false;
}

describe('commandPrograms', () => {
  test('finds the program of each simple command, past assignments, wrappers and redirections', () => {
    expect(
      commandPrograms(
        'CGO_ENABLED=0 go vet ./... && golangci-lint run 2>&1 | tee lint.log; env -i A=1 actionlint -color',
      ),
    ).toEqual(['go', 'golangci-lint', 'tee', 'actionlint']);
    expect(commandPrograms('if [ -f x ]; then shellcheck *.sh; fi')).toEqual([
      '[',
      'shellcheck',
      'fi',
    ]);
    expect(commandPrograms('(cd web && pnpm test) || exit 1')).toEqual(['cd', 'pnpm', 'exit']);
    expect(commandPrograms('> out.txt jq . data.json\n# a comment line\nyq e .a x.yaml')).toEqual([
      'jq',
      'yq',
    ]);
  });

  test('keeps quoted text and command substitutions inside their word', () => {
    expect(
      commandPrograms(`echo "a; b \\" && c" 'd | e' && go test $(go list ./... | grep -v x)`),
    ).toEqual(['echo', 'go']);
  });
});

describe('wantedTools', () => {
  test('takes every pin, the first pin of a tool winning, and the newest Go any go.mod asks for', () => {
    const files = new Map([
      [
        'mise.toml',
        '[tools]\nnode = "22"\nterraform = ["1.9.0", "1.8.0"]\n"aqua:rhysd/actionlint" = { version = "1.7.12" }\n[env]\nX = "1"\n',
      ],
      ['.tool-versions', 'node 20.1.0\nshellcheck 0.10.0 # pinned\n'],
      ['.nvmrc', 'v18.2.0\n'],
      [
        'package.json',
        JSON.stringify({ engines: { node: '>=18' }, packageManager: 'pnpm@9.15.9+sha512.abc' }),
      ],
      ['rust-toolchain.toml', '[toolchain]\nchannel = "1.80"\n'],
      ['.python-version', '# the interpreter\n3.12.1\n'],
    ]);
    const modules = ['module a\n\ngo 1.24.3\n', 'module b\n\ngo 1.23\n\ntoolchain go1.24.10\n'];
    expect(wantedTools(files, modules, [], absent)).toEqual([
      { name: 'node', version: '22', source: 'mise.toml' },
      { name: 'terraform', version: '1.9.0', source: 'mise.toml' },
      { name: 'aqua:rhysd/actionlint', version: '1.7.12', source: 'mise.toml' },
      { name: 'shellcheck', version: '0.10.0', source: '.tool-versions' },
      { name: 'go', version: '1.24.10', source: 'go.mod' },
      { name: 'pnpm', version: '9.15.9', source: 'package.json' },
      { name: 'rust', version: '1.80', source: 'rust-toolchain.toml' },
      { name: 'python', version: '3.12.1', source: '.python-version' },
    ]);
  });

  test('reads node from .nvmrc words and package.json ranges, and refuses a version that is a path', () => {
    const read = (files: readonly (readonly [string, string])[]) =>
      wantedTools(new Map(files), [], [], absent).map(({ name, version }) => `${name}@${version}`);
    expect(read([['.nvmrc', 'lts/iron\n']])).toEqual(['node@lts-iron']);
    expect(read([['.node-version', 'lts/*']])).toEqual(['node@lts']);
    expect(read([['.nvmrc', 'node']])).toEqual(['node@latest']);
    expect(read([['package.json', '{"engines":{"node":"^20.11"}}']])).toEqual(['node@20.11']);
    expect(read([['package.json', '{"engines":{"node":">=18 <21"}}']])).toEqual([]);
    expect(read([['package.json', 'not json']])).toEqual([]);
    expect(read([['rust-toolchain', 'nightly-2026-01-01\n']])).toEqual(['rust@nightly-2026-01-01']);
    expect(read([['mise.toml', '[tools]\nnode = "path:/usr/local"\n"--force" = "1"\n']])).toEqual(
      [],
    );
    expect(read([['mise.toml', 'not = [toml']])).toEqual([]);
  });

  test('adds, at the latest version, the tool of each program a command runs that nothing provides yet', () => {
    const commands = [
      { kind: 'check' as const, name: 'lint', run: 'actionlint && gofmt -l . && ./scripts/x.sh' },
      { kind: 'check' as const, name: 'unit', run: 'go test ./... && npm test && cd web && 10' },
      { kind: 'setup' as const, name: 'native', run: 'make build && rg TODO' },
    ];
    const present = (program: string) => program === 'make';
    expect(wantedTools(nothing, ['go 1.24.3'], commands, present)).toEqual([
      { name: 'go', version: '1.24.3', source: 'go.mod' },
      { name: 'actionlint', version: 'latest', source: 'check lint' },
      { name: 'node', version: 'latest', source: 'check unit' },
      { name: 'ripgrep', version: 'latest', source: 'setup native' },
    ]);
  });
});
