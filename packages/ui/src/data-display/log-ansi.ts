/** The colour an ANSI code asks for, one of the eight terminal colours; the line's own colour when unset. */
export type AnsiTone = 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white';

/** One run of output text with the style its ANSI codes set. */
export type AnsiPart = {
  readonly text: string;
  readonly tone: AnsiTone | undefined;
  readonly bold: boolean;
  readonly dim: boolean;
};

type Style = Omit<AnsiPart, 'text'>;

const ESC = String.fromCharCode(27);

const BELL = String.fromCharCode(7);

/** Colour and cursor codes, operating system commands, and any other two-character escape. */
const ESCAPES = new RegExp(
  `${ESC}\\[([0-9;?]*)([@-~])|${ESC}\\][^${BELL}${ESC}]*(?:${BELL}|${ESC}\\\\)?|${ESC}[@-_]?`,
  'g',
);

const TONES: readonly AnsiTone[] = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
];

const PLAIN: Style = { tone: undefined, bold: false, dim: false };

/**
 * Says whether a line holds an escape character, so plain lines skip the parser.
 * @param line The line.
 * @returns True when it holds one.
 */
export const hasAnsi = (line: string): boolean => line.includes(ESC);

/**
 * Removes every escape sequence, for search and the downloaded log.
 * @param line The line.
 * @returns The text a terminal would show.
 */
export const stripAnsi = (line: string): string => line.replace(ESCAPES, '');

/**
 * Reads the colour of a 256-colour code; only the first 16 map to the terminal colours, the rest keep the line's own.
 * @param n The colour number.
 * @returns The tone, or undefined.
 */
const toneOf256 = (n: number | undefined): AnsiTone | undefined =>
  n === undefined || n > 15 ? undefined : TONES[n % 8];

/**
 * Applies one SGR code list to a style; background, 24-bit colour and unknown codes are skipped.
 * @param style The style before.
 * @param codes The numbers between the bracket and the m.
 * @returns The style after.
 */
const styled = (style: Style, codes: readonly number[]): Style => {
  let next = style;
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i] ?? 0;
    if (code === 0) next = PLAIN;
    else if (code === 1) next = { ...next, bold: true };
    else if (code === 2) next = { ...next, dim: true };
    else if (code === 22) next = { ...next, bold: false, dim: false };
    else if (code === 39) next = { ...next, tone: undefined };
    else if (code >= 30 && code <= 37) next = { ...next, tone: TONES[code - 30] };
    else if (code >= 90 && code <= 97) next = { ...next, tone: TONES[code - 90] };
    else if (code === 38 || code === 48) {
      const mode = codes[i + 1];
      if (code === 38) next = { ...next, tone: mode === 5 ? toneOf256(codes[i + 2]) : undefined };
      i += mode === 5 ? 2 : mode === 2 ? 4 : 1;
    }
  }
  return next;
};

/**
 * Splits a line of tool output into styled runs; colour codes set the style, every other escape is dropped, and nothing is ever read as markup.
 * @param line The line, escapes included.
 * @returns The runs in order, without empty ones.
 */
export const ansiParts = (line: string): readonly AnsiPart[] => {
  const parts: AnsiPart[] = [];
  let style = PLAIN;
  let at = 0;
  for (const match of line.matchAll(ESCAPES)) {
    if (match.index > at) parts.push({ ...style, text: line.slice(at, match.index) });
    if (match[2] === 'm') {
      const codes = (match[1] ?? '').split(';').map((code) => Number.parseInt(code, 10) || 0);
      style = styled(style, codes);
    }
    at = match.index + match[0].length;
  }
  if (at < line.length) parts.push({ ...style, text: line.slice(at) });
  return parts;
};
