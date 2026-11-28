/** What a caller can do about a failure, shared by every package's error catalog. */
export type ErrorKind =
  | 'invalid'
  | 'rejected'
  | 'unauthenticated'
  | 'denied'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'unavailable'
  | 'internal';

/** One entry of a package's error catalog; `#{name}` marks a placeholder. */
export interface ErrorEntry {
  readonly kind: ErrorKind;
  readonly description: string;
  readonly fix: string;
}

/** A package's error catalog, keyed by `error_<snake_case>` codes. */
export type ErrorCatalog = Readonly<Record<`error_${string}`, ErrorEntry>>;

type Placeholders<Text extends string> = Text extends `${string}#{${infer Name}}${infer Rest}`
  ? Name | Placeholders<Rest>
  : never;

/** The values an entry's placeholders need, one per name. */
export type ParamsOf<Entry extends ErrorEntry> = {
  readonly [Name in Placeholders<Entry['description']> | Placeholders<Entry['fix']>]:
    | string
    | number;
};

type ParamsArgument<Entry extends ErrorEntry> = [keyof ParamsOf<Entry>] extends [never]
  ? []
  : [params: ParamsOf<Entry>];

/** A failure a person can fix: what is wrong, and the one thing to do about it. */
export interface Problem {
  readonly code: `error_${string}`;
  readonly kind: ErrorKind;
  readonly message: string;
  readonly fix: string;
}

/** Every problem an operation found, never empty when returned as a failure. */
export type Problems = readonly Problem[];

const placeholder = /#\{([^}]+)\}/g;

/**
 * Replaces each `#{name}` in a text with its value.
 * @param text The catalog text.
 * @param params One value per placeholder.
 * @returns The rendered text.
 */
function render(text: string, params: Readonly<Record<string, string | number>>): string {
  return text.replace(placeholder, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`missing parameter "${name}" for "${text}"`);
    return String(value);
  });
}

/**
 * Builds a problem from a catalog entry; the compiler checks that every placeholder gets a value.
 * @param catalog The package's error catalog.
 * @param code The entry to use.
 * @param params The placeholder values, when the entry has placeholders.
 * @returns The problem with its message and fix rendered.
 */
export function problem<
  Catalog extends ErrorCatalog,
  Code extends keyof Catalog & `error_${string}`,
>(catalog: Catalog, code: Code, ...params: ParamsArgument<Catalog[Code]>): Problem {
  const entry: ErrorEntry | undefined = catalog[code];
  if (entry === undefined) throw new Error(`unknown error code "${code}"`);
  const values: Readonly<Record<string, string | number>> = params[0] ?? {};
  return {
    code,
    kind: entry.kind,
    message: render(entry.description, values),
    fix: render(entry.fix, values),
  };
}
