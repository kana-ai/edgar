import { describe, expect, test } from 'bun:test';
import { languageOf } from '../../src/code/languages';
import { outline } from '../../src/code/outline';

/**
 * Outlines inline source as a file with the given name, as `start-end kind name` rows indented by depth.
 * @param path The file name, which picks the language.
 * @param source The source text.
 * @returns The rows.
 */
async function rows(path: string, source: string): Promise<readonly string[]> {
  const language = languageOf(path);
  if (language === undefined) throw new Error(`no language for ${path}`);
  const entries = await outline(source, language);
  if (!entries.ok) throw new Error(entries.error);
  return entries.value.map(
    (entry) =>
      `${'  '.repeat(entry.depth)}${entry.start}-${entry.end} ${entry.kind} ${entry.qualified}`,
  );
}

describe('languageOf', () => {
  test('reads every supported extension and refuses the rest', () => {
    for (const path of ['a.js', 'a.mjs', 'a.cjs', 'a.jsx', 'a.ts', 'a.mts', 'a.cts', 'a.tsx'])
      expect(languageOf(path)).toBeDefined();
    expect(languageOf('a.go')?.grammar).toBe('go');
    expect(languageOf('a.py')?.grammar).toBe('python');
    expect(languageOf('a.rs')?.grammar).toBe('rust');
    expect(languageOf('README.md')).toBeUndefined();
    expect(languageOf('Makefile')).toBeUndefined();
  });
});

describe('outline by language', () => {
  test('JavaScript: functions, classes, methods, fields, const arrows and objects of functions', async () => {
    const source = [
      'function top() {',
      '  const inner = () => 1;',
      '}',
      'class A {',
      '  x = () => 1;',
      '  m() {}',
      '}',
      'const table = { run() {}, "quoted": function () {}, n: 1 };',
      'const plain = { n: 1 };',
      'export const answer = 42;',
      'function* gen() {}',
      'export default function () {}',
    ].join('\n');
    expect(await rows('a.js', source)).toEqual([
      '1-3 function top',
      '  2-2 function top.inner',
      '4-7 class A',
      '  5-5 method A.x',
      '  6-6 method A.m',
      '8-8 object table',
      '  8-8 method table.run',
      '  8-8 method table.quoted',
      '10-10 value answer',
      '11-11 function gen',
      '12-12 function default',
    ]);
  });

  test('TypeScript: interfaces, types, enums, namespaces and asserted objects', async () => {
    const source = [
      'export interface Shape { area(): number; name: string }',
      'export type Id = string;',
      'enum Color { Red }',
      'namespace Geometry { export function scale() {} }',
      'abstract class Base {',
      '  abstract draw(): void;',
      '}',
      'const routes = { home: () => 1 } as const satisfies Record<string, () => number>;',
      'declare function external(): void;',
    ].join('\n');
    expect(await rows('a.ts', source)).toEqual([
      '1-1 interface Shape',
      '  1-1 method Shape.area',
      '2-2 type Id',
      '3-3 enum Color',
      '4-4 namespace Geometry',
      '  4-4 function Geometry.scale',
      '5-7 class Base',
      '  6-6 method Base.draw',
      '8-8 object routes',
      '  8-8 method routes.home',
      '9-9 function external',
    ]);
  });

  test('TSX: components as const arrows and an anonymous default class', async () => {
    const source = ['export const View = () => <div />;', 'export default class {}'].join('\n');
    expect(await rows('a.tsx', source)).toEqual(['1-1 function View', '2-2 class default']);
  });

  test('Go: structs, interfaces, methods by receiver and exported values', async () => {
    const source = [
      'package p',
      'type Server struct{}',
      'type Runner interface {',
      '\tRun()',
      '}',
      'func (s *Server) Start() {}',
      'func (Server) Stop() {}',
      'func New() {}',
      'const Limit, low = 1, 2',
      'const hidden = 3',
    ].join('\n');
    expect(await rows('a.go', source)).toEqual([
      '2-2 struct Server',
      '3-5 interface Runner',
      '  4-4 method Runner.Run',
      '6-6 method Server.Start',
      '7-7 method Server.Stop',
      '8-8 function New',
      '9-9 value Limit',
    ]);
  });

  test('Python: classes, methods with their decorators and nested functions', async () => {
    const source = [
      'class Cart:',
      '    @property',
      '    def total(self):',
      '        pass',
      'def outer():',
      '    def inner():',
      '        pass',
    ].join('\n');
    expect(await rows('a.py', source)).toEqual([
      '1-4 class Cart',
      '  2-4 method Cart.total',
      '5-7 function outer',
      '  6-7 function outer.inner',
    ]);
  });

  test('Rust: structs, impl blocks by type, traits, modules, constants and macros', async () => {
    const source = [
      'pub struct Wrap<T>(T);',
      'impl<T> Display for Wrap<T> {',
      '    fn fmt(&self) {}',
      '}',
      'trait Speak {',
      '    fn say(&self);',
      '}',
      'mod inner {',
      '    pub const LIMIT: u8 = 1;',
      '}',
      'macro_rules! twice { () => {} }',
    ].join('\n');
    expect(await rows('a.rs', source)).toEqual([
      '1-1 struct Wrap',
      '2-4 impl Wrap',
      '  3-3 method Wrap.fmt',
      '5-7 trait Speak',
      '  6-6 method Speak.say',
      '8-10 module inner',
      '  9-9 value inner.LIMIT',
      '11-11 macro twice',
    ]);
  });
});
