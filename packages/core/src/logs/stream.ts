import { fromPromise } from '../result/capture';
import type { Result } from '../result/value';

/** The bytes read from a body, and whether the budget cut it short. */
export interface BoundedBytes {
  readonly bytes: Uint8Array;
  readonly cut: boolean;
}

/**
 * Reads a body up to a byte budget, then cancels it.
 * @param body The body; null reads as empty.
 * @param maxBytes The budget.
 * @returns The bytes and whether the budget cut them, or what the broken read threw.
 */
export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Result<BoundedBytes, unknown>> {
  return fromPromise(
    async () => {
      if (body === null) return { bytes: new Uint8Array(0), cut: false };
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const room = maxBytes - size;
        if (next.value.byteLength > room) {
          chunks.push(next.value.subarray(0, room));
          await reader.cancel();
          return { bytes: Buffer.concat(chunks), cut: true };
        }
        chunks.push(next.value);
        size += next.value.byteLength;
      }
      return { bytes: Buffer.concat(chunks), cut: false };
    },
    (thrown) => thrown,
  );
}
