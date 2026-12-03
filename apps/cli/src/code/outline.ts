import { err, ok, type Result } from '@edgar/core';
import type { Node, Tree } from '@vscode/tree-sitter-wasm';
import { fileURLToPath } from 'node:url';
import type { Kind, Language } from './languages';

/** One symbol of a file: its lines (1-based, inclusive), what it is, its name, its dotted name with its parents, and its nesting depth. */
export interface Entry {
  readonly start: number;
  readonly end: number;
  readonly kind: Kind;
  readonly name: string;
  readonly qualified: string;
  readonly depth: number;
}

/** Where the walk is: the dotted name of the parent, the depth, and whether a function here is a method. */
interface Scope {
  readonly prefix: string;
  readonly depth: number;
  readonly methods: boolean;
}

const methodHolders: ReadonlySet<Kind> = new Set(['class', 'interface', 'impl', 'trait', 'object']);

/**
 * Resolves a file inside the parser package.
 * @param file The file name in its `wasm` folder.
 * @returns The absolute path.
 */
function packaged(file: string): string {
  return fileURLToPath(import.meta.resolve(`@vscode/tree-sitter-wasm/wasm/${file}`));
}

/**
 * Parses source text; the parser runtime and the grammar load here, on first use, so `edgar code lines` and the rest of the command line never load them.
 * @param source The source text.
 * @param language Its language.
 * @returns The syntax tree, or null when the parser gave none.
 */
async function parse(source: string, language: Language): Promise<Tree | null> {
  const { Parser, Language: Grammar } = await import('@vscode/tree-sitter-wasm');
  await Parser.init();
  const parser = new Parser();
  parser.setLanguage(await Grammar.load(packaged(`tree-sitter-${language.grammar}.wasm`)));
  const tree = parser.parse(source);
  parser.delete();
  return tree;
}

/** A symbol found on the walk, and whether it is kept only when it holds another symbol. */
interface Seen {
  readonly entry: Entry;
  readonly whenNested: boolean;
}

/**
 * Reads one node into a symbol and the scope of its children.
 * @param node The node.
 * @param language The language's rules.
 * @param scope Where the walk is.
 * @returns The symbol, if the node names one, and the scope its children are in.
 */
function read(node: Node, language: Language, scope: Scope): { seen?: Seen; inner: Scope } {
  const found = language.rules[node.type]?.(node);
  if (found === undefined) return { inner: scope };
  const kind = found.kind === 'function' && scope.methods ? 'method' : found.kind;
  const span = node.parent?.type === 'decorated_definition' ? node.parent : node;
  const qualified = `${scope.prefix}${found.name}`;
  const entry = {
    start: span.startPosition.row + 1,
    end: node.endPosition.row + 1,
    kind,
    name: found.name,
    qualified,
    depth: scope.depth,
  };
  return {
    seen: { entry, whenNested: found.whenNested === true },
    inner: { prefix: `${qualified}.`, depth: scope.depth + 1, methods: methodHolders.has(kind) },
  };
}

/**
 * Walks the tree in source order with a stack of its own, so a deeply nested expression cannot overflow the call stack.
 * @param root The root node.
 * @param language The language's rules.
 * @returns The symbols in source order, a symbol kept only when nested dropped when it holds none.
 */
function walk(root: Node, language: Language): Entry[] {
  const seen: Seen[] = [];
  const pending: { readonly node: Node; readonly scope: Scope }[] = [
    { node: root, scope: { prefix: '', depth: 0, methods: false } },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { seen: found, inner } = read(next.node, language, next.scope);
    if (found !== undefined) seen.push(found);
    const children = next.node.namedChildren;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== null && child !== undefined) pending.push({ node: child, scope: inner });
    }
  }
  const kept: Entry[] = [];
  for (let index = seen.length - 1; index >= 0; index -= 1) {
    const item = seen[index];
    if (item === undefined) continue;
    const holds = (kept.at(-1)?.depth ?? -1) > item.entry.depth;
    if (!item.whenNested || holds) kept.push(item.entry);
  }
  return kept.reverse();
}

/**
 * Lists every function, method, class, interface, type and exported value of a source file, nested as written.
 * @param source The source text.
 * @param language Its language.
 * @returns The symbols in source order, or why the file could not be parsed.
 */
export async function outline(
  source: string,
  language: Language,
): Promise<Result<readonly Entry[], string>> {
  const tree = await parse(source, language);
  if (tree === null) return err('the parser gave no syntax tree');
  const entries = walk(tree.rootNode, language);
  tree.delete();
  return ok(entries);
}

/**
 * Finds the symbols a name stands for: a plain name, or a dotted one such as `Class.method`, matched against the end of each dotted name.
 * @param entries The outline.
 * @param name The name asked for.
 * @returns Every match, in source order.
 */
export function find(entries: readonly Entry[], name: string): readonly Entry[] {
  return entries.filter(
    (entry) => entry.qualified === name || entry.qualified.endsWith(`.${name}`),
  );
}
