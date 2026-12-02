import { z } from 'zod';

/** A token count; a missing or bad one reads as zero. */
const count = z.int().min(0).catch(0);

/** The usage of a Responses answer: input, output, and the cached and written part of the input. */
const usage = z.object({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: z
    .object({ cached_tokens: count, cache_write_tokens: count.optional() })
    .nullish(),
});

/** The Responses events and answer that carry usage: the stream's completed event, or a whole response. */
export const UsageEvent = z.union([
  z.object({
    type: z.literal('response.completed'),
    response: z.object({ model: z.string(), usage }),
  }),
  z.object({ object: z.literal('response'), model: z.string(), usage }),
]);
