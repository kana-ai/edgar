import { fromThrowing } from '@edgar/core';

/** One setting a change of edgar.toml changed: its dotted key, and its value before and after as text, null while unset. */
export interface ChangedLeaf {
  readonly key: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** The longest key or value kept, in characters, so an audit entry stays far under its size limit. */
const longest = 200;

/** A TOML table as parsed. */
type Table = Readonly<Record<string, unknown>>;

/**
 * Tells whether a parsed TOML value is a table.
 * @param value The value.
 * @returns True for a table, false for a scalar or an array.
 */
function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses TOML text into its tables; text that does not parse reads as empty, so every key of the other side counts as changed.
 * @param text The TOML text.
 * @returns The root table.
 */
function tableOf(text: string): Table {
  const parsed = fromThrowing(
    (): unknown => Bun.TOML.parse(text),
    () => undefined,
  );
  return parsed.ok && isTable(parsed.value) ? parsed.value : {};
}

/**
 * Lists every value under a table by its dotted key; an array is one value.
 * @param table The table.
 * @param prefix The dotted key of the table, empty for the root.
 * @returns Each value by its key.
 */
function leavesOf(table: Table, prefix: string): ReadonlyMap<string, unknown> {
  return new Map(
    Object.entries(table).flatMap(([name, value]) => {
      const key = prefix === '' ? name : `${prefix}.${name}`;
      return isTable(value) ? [...leavesOf(value, key)] : [[key, value] as const];
    }),
  );
}

/**
 * Cuts a text to the longest kept, ending it with an ellipsis when it was longer.
 * @param text The text.
 * @returns The text, at most 200 characters.
 */
function cut(text: string): string {
  return text.length > longest ? `${text.slice(0, longest - 1)}…` : text;
}

/**
 * Writes a value as text: a string as it is, anything else as JSON.
 * @param value The value, undefined while unset.
 * @returns The text, cut, or null while unset.
 */
function textOf(value: unknown): string | null {
  if (value === undefined) return null;
  return cut(typeof value === 'string' ? value : JSON.stringify(value));
}

/**
 * Lists the settings that differ between two texts of edgar.toml, key by key, in the order the keys first appear.
 * @param before The text on disk before the change.
 * @param after The text written.
 * @returns Each changed key with its value before and after.
 */
export function changedLeaves(before: string, after: string): readonly ChangedLeaf[] {
  const [old, next] = [leavesOf(tableOf(before), ''), leavesOf(tableOf(after), '')];
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((key) => {
    const [was, is] = [old.get(key), next.get(key)];
    return JSON.stringify(was) === JSON.stringify(is)
      ? []
      : [{ key: cut(key), before: textOf(was), after: textOf(is) }];
  });
}
