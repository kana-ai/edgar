import { z } from 'zod';

/** A token count; a missing or bad one reads as zero. */
const count = z.int().min(0).catch(0);

/** The usage fields of a Messages answer or stream event; a later event repeats only some of them. */
const usage = z.object({
  input_tokens: count.optional(),
  output_tokens: count.optional(),
  cache_read_input_tokens: count.nullish(),
  cache_creation_input_tokens: count.nullish(),
});

/** The Messages events and answer that carry usage: the stream's start and its deltas, or a whole message. */
export const UsageEvent = z.union([
  z.object({
    type: z.literal('message_start'),
    message: z.object({ model: z.string(), usage }),
  }),
  z.object({ type: z.literal('message_delta'), usage }),
  z.object({ model: z.string(), usage, type: z.literal('message') }),
]);
