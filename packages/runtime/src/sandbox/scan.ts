import { err, fromPromise, ok, type Result } from '@edgar/core';
import { keyShapes, type KeyRule } from '../transcript/redact';

const keyRules = Object.keys(keyShapes).filter((rule): rule is KeyRule =>
  Object.hasOwn(keyShapes, rule),
);

/** Why an added line was flagged: a known key shape, or a credential store value. */
export type ScanRule = KeyRule | 'stored';

/** One flagged added line; it never holds the matched text. */
export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly rule: ScanRule;
}

/** Why a push is refused: secrets were found, or the diff could not be scanned to its end. */
export type ScanRefusal =
  | { readonly reason: 'secrets'; readonly findings: readonly Finding[] }
  | { readonly reason: 'unreadable' }
  | { readonly reason: 'aborted' }
  | { readonly reason: 'too_large'; readonly limit: number };

/** The scan's deadline, and an optional size bound in bytes (16 MiB unless set). */
export interface ScanOptions {
  readonly signal: AbortSignal;
  readonly maxBytes?: number;
}

interface Position {
  file: string;
  line: number;
  oldLeft: number;
  newLeft: number;
}

const hunkHeader = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const storedMinimum = 8;
const defaultLimit = 16 * 1024 * 1024;

/**
 * Reads the new file's path from a `+++` header.
 * @param header The header, without `+++ `.
 * @returns The path, without its `b/` prefix, quotes or timestamp.
 */
function pathOf(header: string): string {
  const name = (header.split('\t')[0] ?? '').replace(/^"(.*)"$/, '$1');
  return name.startsWith('b/') ? name.slice(2) : name;
}

/**
 * Lists the rules one added line breaks.
 * @param content The line, without its marker.
 * @param stored The credential store values long enough to scan for.
 * @returns The rules, each at most once.
 */
function rulesBroken(content: string, stored: readonly string[]): readonly ScanRule[] {
  const keys: readonly ScanRule[] = keyRules.filter((rule) => keyShapes[rule].test(content));
  return stored.some((value) => content.includes(value)) ? [...keys, 'stored'] : keys;
}

/**
 * Moves through one line of a hunk, flagging it when it is added.
 * @param position Where the scan is; updated.
 * @param text The line.
 * @param stored The credential store values long enough to scan for.
 * @param findings Where findings go; appended.
 * @returns False when the line does not belong to the hunk, which then ends.
 */
function hunkLine(
  position: Position,
  text: string,
  stored: readonly string[],
  findings: Finding[],
): boolean {
  const marker = text.charAt(0);
  if (marker === '+') {
    const line = position.line;
    findings.push(
      ...rulesBroken(text.slice(1), stored).map((rule) => ({ file: position.file, line, rule })),
    );
    position.line += 1;
    position.newLeft -= 1;
    return true;
  }
  if (marker === '-') position.oldLeft -= 1;
  if (marker === ' ' || marker === '') {
    position.line += 1;
    position.oldLeft -= 1;
    position.newLeft -= 1;
  }
  return marker === '+' || marker === '-' || marker === ' ' || marker === '' || marker === '\\';
}

/**
 * Reads one line of the diff: a hunk line while a hunk has lines left, else a file or hunk header.
 * @param position Where the scan is; updated.
 * @param text The line, without its line break.
 * @param stored The credential store values long enough to scan for.
 * @param findings Where findings go; appended.
 */
function readLine(
  position: Position,
  text: string,
  stored: readonly string[],
  findings: Finding[],
): void {
  const inHunk = position.oldLeft > 0 || position.newLeft > 0;
  if (inHunk && hunkLine(position, text, stored, findings)) return;
  position.oldLeft = 0;
  position.newLeft = 0;
  if (text.startsWith('+++ ')) {
    position.file = pathOf(text.slice(4));
    return;
  }
  const hunk = hunkHeader.exec(text);
  if (hunk === null) return;
  position.oldLeft = Number(hunk[1] ?? '1');
  position.line = Number(hunk[2]);
  position.newLeft = Number(hunk[3] ?? '1');
}

interface Scan {
  readonly position: Position;
  readonly stored: readonly string[];
  readonly findings: Finding[];
  carry: string;
}

/**
 * Scans every whole line in a decoded piece of the diff and keeps the unfinished last line for the next piece, so a match split across chunks is still seen whole.
 * @param scan The scan's state; updated.
 * @param text The decoded piece.
 */
function take(scan: Scan, text: string): void {
  const end = text.lastIndexOf('\n');
  if (end === -1) {
    scan.carry += text;
    return;
  }
  const lines = `${scan.carry}${text.slice(0, end)}`.split('\n');
  scan.carry = text.slice(end + 1);
  for (const line of lines) {
    readLine(scan.position, line.replace(/\r$/, ''), scan.stored, scan.findings);
  }
}

/**
 * Resolves once the signal fires.
 * @param signal The scan's deadline.
 * @returns A promise of "aborted".
 */
function fired(signal: AbortSignal): Promise<'aborted'> {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
}

/**
 * Asks the stream to stop and refuses; it does not wait for the stream, since a stalled one may never answer, and a late failure to stop changes nothing once the push is refused.
 * @param iterator The stream's iterator.
 * @param refusal Why the scan stopped.
 * @returns The refusal.
 */
async function refuse(
  iterator: AsyncIterator<Uint8Array>,
  refusal: ScanRefusal,
): Promise<Result<never, ScanRefusal>> {
  const stopping = fromPromise(
    async () => iterator.return?.(),
    () => undefined,
  );
  await Promise.race([Promise.resolve(), stopping]);
  return err(refusal);
}

/**
 * Reads the stream to its end, within the signal's deadline and the size bound; a stream failure rejects.
 * @param iterator The stream's iterator.
 * @param scan The scan's state; updated.
 * @param options The deadline and the size bound.
 * @returns Nothing once the whole diff was read, or why it stopped early.
 */
async function drain(
  iterator: AsyncIterator<Uint8Array>,
  scan: Scan,
  options: ScanOptions,
): Promise<Result<undefined, ScanRefusal>> {
  const limit = options.maxBytes ?? defaultLimit;
  const stop = fired(options.signal);
  const decoder = new TextDecoder();
  let bytes = 0;
  for (;;) {
    if (options.signal.aborted) return refuse(iterator, { reason: 'aborted' });
    const next = await Promise.race([iterator.next(), stop]);
    if (next === 'aborted') return refuse(iterator, { reason: 'aborted' });
    if (next.done === true) break;
    bytes += next.value.byteLength;
    if (bytes > limit) return refuse(iterator, { reason: 'too_large', limit });
    take(scan, decoder.decode(next.value, { stream: true }));
  }
  take(scan, `${decoder.decode()}\n`);
  return ok(undefined);
}

/**
 * Scans the added lines of a unified diff, as it streams, for known key shapes and credential store values of 8 characters or more, before a push. Only a diff read to its end with nothing found passes.
 * @param diff The diff's bytes, such as a ReadableStream.
 * @param secrets The credential store's values.
 * @param options The deadline and the size bound.
 * @returns Nothing for a clean diff; else the findings (file, line and rule, never the text), or why the diff could not be read to its end.
 */
export async function scanDiff(
  diff: AsyncIterable<Uint8Array>,
  secrets: readonly string[],
  options: ScanOptions,
): Promise<Result<undefined, ScanRefusal>> {
  const scan: Scan = {
    position: { file: '', line: 0, oldLeft: 0, newLeft: 0 },
    stored: secrets.filter((value) => value.length >= storedMinimum),
    findings: [],
    carry: '',
  };
  const iterator = diff[Symbol.asyncIterator]();
  const drained = await fromPromise(
    async () => drain(iterator, scan, options),
    (): ScanRefusal => ({ reason: 'unreadable' }),
  );
  if (!drained.ok) return err(drained.error);
  if (!drained.value.ok) return drained.value;
  if (scan.findings.length > 0) return err({ reason: 'secrets', findings: scan.findings });
  return ok(undefined);
}
