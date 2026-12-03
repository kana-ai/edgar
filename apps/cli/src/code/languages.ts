import type { Node } from '@vscode/tree-sitter-wasm';
import { extname } from 'node:path';

/** What an outline line names. */
export type Kind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'namespace'
  | 'object'
  | 'value'
  | 'struct'
  | 'trait'
  | 'impl'
  | 'module'
  | 'macro';

/** A symbol a rule found on one node; `whenNested` keeps it only when it holds another symbol. */
interface Found {
  readonly kind: Kind;
  readonly name: string;
  readonly whenNested?: true;
}

/** Reads one syntax node into a symbol, or undefined when the node names none. */
type Rule = (node: Node) => Found | undefined;

/** A language: the grammar file it parses with and its rules by node type. */
export interface Language {
  readonly grammar: string;
  readonly rules: Readonly<Record<string, Rule>>;
}

const functionTypes = new Set([
  'arrow_function',
  'function_expression',
  'function',
  'generator_function',
]);

/**
 * Reads the text of a node's field.
 * @param node The node.
 * @param field The field name.
 * @returns The text, or undefined when the field is absent.
 */
function field(node: Node, field: string): string | undefined {
  return node.childForFieldName(field)?.text;
}

/**
 * Builds a rule that names a node by one of its fields.
 * @param kind What the node is.
 * @param name The field that holds its name.
 * @returns The rule.
 */
function named(kind: Kind, name = 'name'): Rule {
  return (node) => {
    const text = field(node, name);
    return text === undefined ? undefined : { kind, name: text };
  };
}

/**
 * Names a declaration that may be the anonymous `export default` one.
 * @param kind What the node is.
 * @returns The rule: the node's name, `default` under an export, else nothing.
 */
function exportable(kind: Kind): Rule {
  return (node) => {
    const name = field(node, 'name') ?? (node.parent?.type === 'export_statement' ? 'default' : '');
    return name === '' ? undefined : { kind, name };
  };
}

const wrappers = new Set([
  'as_expression',
  'satisfies_expression',
  'parenthesized_expression',
  'non_null_expression',
]);

/**
 * Finds the value under type assertions and parentheses, as in `{ ... } as const satisfies T`.
 * @param node The value node.
 * @returns The innermost value's node type.
 */
function valueType(node: Node | null): string {
  let value = node;
  while (value !== null && wrappers.has(value.type)) value = value.namedChild(0);
  return value?.type ?? '';
}

/**
 * Reads a `const` or `let` binding: a function, a class, an exported value, or an object that holds functions.
 * @param node The variable declarator.
 * @returns The symbol, or undefined for a plain local value.
 */
function declarator(node: Node): Found | undefined {
  const name = node.childForFieldName('name');
  if (name?.type !== 'identifier') return undefined;
  const value = valueType(node.childForFieldName('value'));
  if (functionTypes.has(value)) return { kind: 'function', name: name.text };
  if (value === 'class') return { kind: 'class', name: name.text };
  if (node.parent?.parent?.type === 'export_statement') return { kind: 'value', name: name.text };
  return value === 'object' ? { kind: 'object', name: name.text, whenNested: true } : undefined;
}

/**
 * Reads a class field or object property whose value is a function, or an object that holds functions.
 * @param key The field that holds the property's name.
 * @returns The rule.
 */
function property(key: string): Rule {
  return (node) => {
    const name = node.childForFieldName(key);
    const value = valueType(node.childForFieldName('value'));
    if (name === null) return undefined;
    const text = name.type === 'string' ? name.text.slice(1, -1) : name.text;
    if (functionTypes.has(value)) return { kind: 'function', name: text };
    return value === 'object' ? { kind: 'object', name: text, whenNested: true } : undefined;
  };
}

const script: Readonly<Record<string, Rule>> = {
  function_declaration: named('function'),
  generator_function_declaration: named('function'),
  function_signature: named('function'),
  function_expression: exportable('function'),
  arrow_function: exportable('function'),
  class_declaration: named('class'),
  abstract_class_declaration: named('class'),
  class: exportable('class'),
  method_definition: named('method'),
  method_signature: named('method'),
  abstract_method_signature: named('method'),
  field_definition: property('property'),
  public_field_definition: property('name'),
  pair: property('key'),
  variable_declarator: declarator,
  interface_declaration: named('interface'),
  type_alias_declaration: named('type'),
  enum_declaration: named('enum'),
  internal_module: named('namespace'),
  module: named('namespace'),
};

/**
 * Names a Go method by its receiver type and its own name, as `Type.Method`.
 * @param node The method declaration.
 * @returns The symbol.
 */
function goMethod(node: Node): Found | undefined {
  const name = field(node, 'name');
  if (name === undefined) return undefined;
  const receiver = node.childForFieldName('receiver')?.namedChild(0)?.childForFieldName('type');
  const type = receiver?.type === 'pointer_type' ? receiver.namedChild(0) : receiver;
  return {
    kind: 'method',
    name: type === null || type === undefined ? name : `${type.text}.${name}`,
  };
}

/**
 * Reads a Go type: a struct, an interface or another type.
 * @param node The type spec.
 * @returns The symbol.
 */
function goType(node: Node): Found | undefined {
  const name = field(node, 'name');
  if (name === undefined) return undefined;
  const type = node.childForFieldName('type')?.type;
  const kind = type === 'struct_type' ? 'struct' : type === 'interface_type' ? 'interface' : 'type';
  return { kind, name };
}

/**
 * Reads an exported Go constant or variable: its first name, when that name starts upper case.
 * @param node The const or var spec.
 * @returns The symbol, or undefined for an unexported one.
 */
function goValue(node: Node): Found | undefined {
  const name = field(node, 'name');
  return name !== undefined && /^\p{Lu}/u.test(name) ? { kind: 'value', name } : undefined;
}

/**
 * Names a Rust `impl` block by the type it implements, without generic arguments.
 * @param node The impl item.
 * @returns The symbol.
 */
function rustImpl(node: Node): Found | undefined {
  const type = node.childForFieldName('type');
  if (type === null) return undefined;
  return { kind: 'impl', name: field(type, 'type') ?? type.text };
}

const languages = {
  javascript: { grammar: 'javascript', rules: script },
  typescript: { grammar: 'typescript', rules: script },
  tsx: { grammar: 'tsx', rules: script },
  go: {
    grammar: 'go',
    rules: {
      function_declaration: named('function'),
      method_declaration: goMethod,
      method_elem: named('method'),
      type_spec: goType,
      const_spec: goValue,
      var_spec: goValue,
    },
  },
  python: {
    grammar: 'python',
    rules: { function_definition: named('function'), class_definition: named('class') },
  },
  rust: {
    grammar: 'rust',
    rules: {
      function_item: named('function'),
      function_signature_item: named('function'),
      struct_item: named('struct'),
      enum_item: named('enum'),
      union_item: named('struct'),
      trait_item: named('trait'),
      impl_item: rustImpl,
      type_item: named('type'),
      mod_item: named('module'),
      const_item: named('value'),
      static_item: named('value'),
      macro_definition: named('macro'),
    },
  },
} as const satisfies Record<string, Language>;

const byExtension: Readonly<Record<string, Language>> = {
  '.js': languages.javascript,
  '.mjs': languages.javascript,
  '.cjs': languages.javascript,
  '.jsx': languages.javascript,
  '.ts': languages.typescript,
  '.mts': languages.typescript,
  '.cts': languages.typescript,
  '.tsx': languages.tsx,
  '.go': languages.go,
  '.py': languages.python,
  '.rs': languages.rust,
};

/** The file extensions outline and symbol read, for a refusal to name. */
export const supportedExtensions = Object.keys(byExtension);

/**
 * Finds a file's language by its extension.
 * @param path The file path.
 * @returns The language, or undefined when it is not supported.
 */
export function languageOf(path: string): Language | undefined {
  return byExtension[extname(path).toLowerCase()];
}
