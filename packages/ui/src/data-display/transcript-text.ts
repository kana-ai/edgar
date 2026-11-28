/** The colour role of a run of JSON. */
export type JsonTone = 'key' | 'string' | 'value' | 'mark' | 'plain';

/** One run of a markdown line: plain, inline code or bold. */
export type InlinePart = { readonly kind: 'plain' | 'code' | 'bold'; readonly text: string };

const JSON_PART =
  /("(?:[^"\\\n]|\\.)*"?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)|([{}[\],:])|(\s+)|(.)/g;

const INLINE = /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*/g;

/**
 * Splits text into JSON tokens.
 * @param text The text.
 * @returns The tokens without white space, or undefined when a character cannot be JSON.
 */
const jsonParts = (text: string): readonly string[] | undefined => {
  const parts: string[] = [];
  for (const match of text.matchAll(JSON_PART)) {
    if (match[5] !== undefined) return undefined;
    if (match[4] === undefined) parts.push(match[0]);
  }
  return parts;
};

/**
 * Lays JSON out two spaces to a level from its tokens, so output the server cut short still reads.
 * @param text A tool's output.
 * @returns The JSON laid out, or undefined when the text is not an object or array.
 */
export const prettyJson = (text: string): string | undefined => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  const parts = jsonParts(trimmed);
  if (parts === undefined) return undefined;
  let out = '';
  let depth = 0;
  parts.forEach((part, i) => {
    const before = parts[i - 1];
    const closes = part === '}' || part === ']';
    const opened = before === '{' || before === '[';
    if (closes) depth = Math.max(0, depth - 1);
    if (closes ? !opened : opened || before === ',') out += '\n' + '  '.repeat(depth);
    out += part === ':' ? ': ' : part;
    if (part === '{' || part === '[') depth += 1;
  });
  return out;
};

/**
 * Splits one line of laid-out JSON into coloured runs.
 * @param line The line.
 * @returns The runs: keys, strings, other values, marks and the rest.
 */
export const jsonLine = (
  line: string,
): readonly { readonly text: string; readonly tone: JsonTone }[] =>
  [...line.matchAll(JSON_PART)].map((match) => {
    const after = line.slice(match.index + match[0].length).trimStart();
    const tone: JsonTone =
      match[1] !== undefined
        ? after.startsWith(':')
          ? 'key'
          : 'string'
        : match[2] !== undefined
          ? 'value'
          : match[3] !== undefined
            ? 'mark'
            : 'plain';
    return { text: match[0], tone };
  });

/**
 * Splits inline code and bold out of a line; an unclosed mark stays plain text.
 * @param text The line.
 * @returns The runs in order.
 */
export const inlineParts = (text: string): readonly InlinePart[] => {
  const parts: InlinePart[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push({ kind: 'plain', text: text.slice(at, match.index) });
    const [, code, bold] = match;
    if (code !== undefined) parts.push({ kind: 'code', text: code });
    else if (bold !== undefined) parts.push({ kind: 'bold', text: bold });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ kind: 'plain', text: text.slice(at) });
  return parts;
};
