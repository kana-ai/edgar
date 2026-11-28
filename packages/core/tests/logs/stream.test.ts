import { describe, expect, test } from 'bun:test';
import { readBounded } from '../../src/logs/stream';

/**
 * Builds a body that sends the given chunks.
 * @param chunks The chunks.
 * @returns The stream.
 */
function body(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('readBounded', () => {
  test('reads a body under the budget whole', async () => {
    const read = await readBounded(body(['ab', 'cd']), 10);
    expect(read).toMatchObject({ ok: true, value: { cut: false } });
    if (read.ok) expect(new TextDecoder().decode(read.value.bytes)).toBe('abcd');
  });

  test('stops at the budget and says it cut the body', async () => {
    const read = await readBounded(body(['abc', 'def', 'ghi']), 5);
    expect(read).toMatchObject({ ok: true, value: { cut: true } });
    if (read.ok) expect(new TextDecoder().decode(read.value.bytes)).toBe('abcde');
  });

  test('reads no body as empty', async () => {
    expect(await readBounded(null, 5)).toMatchObject({ ok: true, value: { cut: false } });
  });

  test('turns a broken body into a failure', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('reset'));
      },
    });
    expect(await readBounded(broken, 5)).toMatchObject({ ok: false });
  });
});
