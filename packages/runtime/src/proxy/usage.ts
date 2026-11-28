import { fromThrowing } from '@edgar/core';
import { z } from 'zod';
import type { Usage } from '../port/types';

/** The upstream vendors whose usage the proxy reads. */
export type Vendor = 'anthropic' | 'openai';

const count = z.int().min(0).catch(0);

const anthropicUsage = z.object({
  input_tokens: count.optional(),
  output_tokens: count.optional(),
  cache_read_input_tokens: count.nullish(),
  cache_creation_input_tokens: count.nullish(),
});

const anthropicEvent = z.union([
  z.object({
    type: z.literal('message_start'),
    message: z.object({ model: z.string(), usage: anthropicUsage }),
  }),
  z.object({ type: z.literal('message_delta'), usage: anthropicUsage }),
  z.object({ model: z.string(), usage: anthropicUsage, type: z.literal('message') }),
]);

const openaiUsage = z.object({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: z
    .object({ cached_tokens: count, cache_write_tokens: count.optional() })
    .nullish(),
});

const openaiEvent = z.union([
  z.object({
    type: z.literal('response.completed'),
    response: z.object({ model: z.string(), usage: openaiUsage }),
  }),
  z.object({ object: z.literal('response'), model: z.string(), usage: openaiUsage }),
]);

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

/**
 * Folds one Anthropic payload in: `message_start` gives the input side, `message_delta` the final counts, which win.
 * @param usage The usage so far.
 * @param payload One event or a whole message.
 * @returns The usage, complete once a final count arrived.
 */
function foldAnthropic(usage: Usage, payload: unknown): Usage {
  const event = anthropicEvent.safeParse(payload);
  if (!event.success) return usage;
  const data = event.data;
  const fields =
    data.type === 'message_delta'
      ? data.usage
      : data.type === 'message'
        ? data.usage
        : data.message.usage;
  return {
    model:
      data.type === 'message_delta'
        ? usage.model
        : data.type === 'message'
          ? data.model
          : data.message.model,
    inputTokens: fields.input_tokens ?? usage.inputTokens,
    outputTokens: fields.output_tokens ?? usage.outputTokens,
    cacheReadTokens: fields.cache_read_input_tokens ?? usage.cacheReadTokens,
    cacheWriteTokens: fields.cache_creation_input_tokens ?? usage.cacheWriteTokens,
    complete: usage.complete || data.type !== 'message_start',
  };
}

/**
 * Folds one OpenAI Responses payload in; `input_tokens` counts every input token, so cache reads and writes are taken out of it.
 * @param usage The usage so far.
 * @param payload One event or a whole response.
 * @returns The usage, complete once the completed event arrived.
 */
function foldOpenai(usage: Usage, payload: unknown): Usage {
  const event = openaiEvent.safeParse(payload);
  if (!event.success) return usage;
  const response = 'response' in event.data ? event.data.response : event.data;
  const cached = response.usage.input_tokens_details?.cached_tokens ?? 0;
  const written = response.usage.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    model: response.model,
    inputTokens: Math.max(0, response.usage.input_tokens - cached - written),
    outputTokens: response.usage.output_tokens,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
    complete: true,
  };
}

/** One usage fold per vendor. */
const folds = { anthropic: foldAnthropic, openai: foldOpenai } as const satisfies Record<
  Vendor,
  (usage: Usage, payload: unknown) => Usage
>;

/** Reads a body as it streams, keeping only the usage: SSE `data:` lines are folded one by one, a plain JSON body is kept up to the limit. */
export interface UsageMeter {
  readonly push: (chunk: Uint8Array) => void;
  readonly usage: () => Usage;
}

/**
 * Builds a usage meter; a line or plain body longer than the limit is dropped and makes the usage incomplete.
 * @param vendor Whose events to read.
 * @param limit The most characters held at once.
 * @returns The meter.
 */
export function usageMeter(vendor: Vendor, limit: number): UsageMeter {
  const decoder = new TextDecoder();
  const fold = folds[vendor];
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

/**
 * Reads a whole body at once.
 * @param vendor Whose events to read.
 * @returns The reader.
 */
function wholeReader(vendor: Vendor): (body: string) => Usage {
  return (body) => {
    const meter = usageMeter(vendor, Number.MAX_SAFE_INTEGER);
    meter.push(new TextEncoder().encode(body));
    return meter.usage();
  };
}

/** One whole-body usage reader per vendor. */
export const usageReaders = {
  anthropic: wholeReader('anthropic'),
  openai: wholeReader('openai'),
} as const satisfies Record<Vendor, (body: string) => Usage>;
