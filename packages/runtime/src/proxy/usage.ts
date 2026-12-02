import { fromThrowing } from '@edgar/core';
import type { UsageFold } from '../port/provider';
import type { Usage } from '../port/types';

/** A usage with nothing counted yet; `complete` turns true only when the vendor reported usage. */
export const emptyUsage: Usage = {
  model: '',
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  complete: false,
};

/**
 * Adds two usages field by field, so no token field can drop out of a sum.
 * @param left One usage.
 * @param right The other.
 * @returns The sum; complete only when both are, the model of whichever names one.
 */
export function addUsage(left: Usage, right: Usage): Usage {
  return {
    model: left.model === '' ? right.model : left.model,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    complete: left.complete && right.complete,
  };
}

/**
 * Parses one JSON payload.
 * @param text The text.
 * @returns The value, or undefined when it is not JSON.
 */
function parsed(text: string): unknown {
  const value = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  return value.ok ? value.value : undefined;
}

/** Reads a body as it streams, keeping only the usage: SSE `data:` lines are folded one by one, a plain JSON body is kept up to the limit. */
export interface UsageMeter {
  readonly push: (chunk: Uint8Array) => void;
  readonly usage: () => Usage;
}

/**
 * Builds a usage meter; a line or plain body longer than the limit is dropped and makes the usage incomplete.
 * @param fold How the provider's events are read.
 * @param limit The most characters held at once.
 * @returns The meter.
 */
export function usageMeter(fold: UsageFold, limit: number): UsageMeter {
  const decoder = new TextDecoder();
  let usage = emptyUsage;
  let line = '';
  let plain = '';
  let streamed = false;
  let plainOverflow = false;
  let lineOverflow = false;
  const take = (text: string): void => {
    if (!text.startsWith('data:')) return;
    streamed = true;
    usage = fold(usage, parsed(text.slice(5).trim()));
  };
  return {
    push: (chunk) => {
      const text = decoder.decode(chunk, { stream: true });
      plainOverflow = plainOverflow || plain.length + text.length > limit;
      plain = plainOverflow ? '' : plain + text;
      const parts = (line + text).split('\n');
      line = parts.pop() ?? '';
      lineOverflow = lineOverflow || line.length > limit;
      line = line.length > limit ? '' : line;
      parts.forEach(take);
    },
    usage: () => {
      take(line);
      const read = streamed ? usage : fold(usage, parsed(plain));
      return (streamed ? lineOverflow : plainOverflow) ? { ...read, complete: false } : read;
    },
  };
}
