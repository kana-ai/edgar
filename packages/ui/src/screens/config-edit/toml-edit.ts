import { diffLines, type FileDiff } from './diff-lines';

export type ConfigEdit = {
  /** The file as it will be written. */
  readonly after: string;
  /** What changes, with the three lines above it. */
  readonly diff: FileDiff;
  /** The same change as one CLI command. */
  readonly command: string;
};

const BARE = /^(-?\d+(\.\d+)?|true|false)$/;

/** A TOML value as written: numbers and booleans bare, everything else a quoted string. */
export const tomlLiteral = (value: string): string =>
  BARE.test(value) ? value : JSON.stringify(value);

const header = (line: string): string | undefined => /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1];

/** Sets `section.name` in a TOML file, adding the line or the section when it is missing. */
export const setTomlValue = (text: string, key: string, value: string): string => {
  const dot = key.lastIndexOf('.');
  const section = key.slice(0, dot);
  const name = key.slice(dot + 1);
  const entry = `${name} = ${tomlLiteral(value)}`;
  const lines = text.split('\n');
  const start = lines.findIndex((line) => header(line) === section);
  if (start === -1) return [...lines, '', `[${section}]`, entry].join('\n');
  const after = lines.slice(start + 1).findIndex((line) => header(line) !== undefined);
  const end = after === -1 ? lines.length : start + 1 + after;
  const own = new RegExp(`^\\s*${name}\\s*=`);
  const at = lines.slice(start + 1, end).findIndex((line) => own.test(line));
  if (at !== -1) return lines.map((line, i) => (i === start + 1 + at ? entry : line)).join('\n');
  let last = end - 1;
  while (last > start && lines[last]?.trim() === '') last -= 1;
  return [...lines.slice(0, last + 1), entry, ...lines.slice(last + 1)].join('\n');
};

const WRAP_AT = 48;

/** `edgar config set key value`, broken before the value when the line runs long. */
export const configCommand = (key: string, value: string): string => {
  const head = `edgar config set ${key}`;
  const arg = tomlLiteral(value);
  return head.length + 1 + arg.length > WRAP_AT ? `${head} \\\n  ${arg}` : `${head} ${arg}`;
};

/** One setting changed the way Settings writes it: the new file, its diff and the CLI twin. */
export const editConfig = (text: string, key: string, value: string): ConfigEdit => {
  const after = setTomlValue(text, key, value);
  return { after, diff: diffLines(text, after, 3), command: configCommand(key, value) };
};
