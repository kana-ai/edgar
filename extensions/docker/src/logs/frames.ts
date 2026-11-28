/** One line a container wrote, with the stream it went to. */
export interface RawLine {
  readonly stream: 'stdout' | 'stderr';
  readonly text: string;
}

const headerBytes = 8;

/**
 * Tells whether a logs body is Docker's multiplexed stream, from its content type or, for older engines, from the shape of its first header.
 * @param contentType The answer's content type.
 * @param bytes The body.
 * @returns True for the multiplexed stream, false for a TTY's raw stream.
 */
export function isMultiplexed(contentType: string | null, bytes: Uint8Array): boolean {
  if (contentType?.includes('multiplexed-stream') === true) return true;
  if (contentType?.includes('raw-stream') === true) return false;
  return (
    bytes.length >= headerBytes &&
    (bytes[0] ?? 9) <= 2 &&
    bytes[1] === 0 &&
    bytes[2] === 0 &&
    bytes[3] === 0
  );
}

/**
 * Splits a TTY's raw stream into lines, all on stdout.
 * @param bytes The body.
 * @param cut Whether the budget cut the body, so its last line may be partial.
 * @returns The whole lines.
 */
function rawLines(bytes: Uint8Array, cut: boolean): RawLine[] {
  const parts = new TextDecoder().decode(bytes).split('\n');
  const last = parts.pop() ?? '';
  if (!cut && last !== '') parts.push(last);
  return parts.map((text) => ({ stream: 'stdout', text: text.replace(/\r$/, '') }));
}

/**
 * Splits Docker's multiplexed stream into lines: each frame is an 8-byte header (stream type, three zero bytes, a big-endian uint32 size) and its payload; a line split over frames of one stream is joined.
 * @param bytes The body.
 * @param cut Whether the budget cut the body, so its last frame or line may be partial.
 * @returns The whole lines, in the order they end.
 */
function multiplexedLines(bytes: Uint8Array, cut: boolean): RawLine[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const carry = { stdout: '', stderr: '' };
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const lines: RawLine[] = [];
  let offset = 0;
  while (offset + headerBytes <= bytes.length) {
    const size = view.getUint32(offset + 4);
    if (offset + headerBytes + size > bytes.length) break;
    const stream: RawLine['stream'] = bytes[offset] === 2 ? 'stderr' : 'stdout';
    const payload = bytes.subarray(offset + headerBytes, offset + headerBytes + size);
    const parts = (carry[stream] + decoders[stream].decode(payload, { stream: true })).split('\n');
    carry[stream] = parts.pop() ?? '';
    lines.push(...parts.map((text) => ({ stream, text })));
    offset += headerBytes + size;
  }
  if (offset === bytes.length && !cut)
    for (const stream of ['stdout', 'stderr'] as const)
      if (carry[stream] !== '') lines.push({ stream, text: carry[stream] });
  return lines;
}

/**
 * Splits a logs body into its whole lines.
 * @param bytes The body.
 * @param multiplexed Whether it is the multiplexed stream.
 * @param cut Whether the budget cut it.
 * @returns The whole lines; a partial line at a cut is left for the next read.
 */
export function linesOf(bytes: Uint8Array, multiplexed: boolean, cut: boolean): readonly RawLine[] {
  return multiplexed ? multiplexedLines(bytes, cut) : rawLines(bytes, cut);
}
