import {
  err,
  fromPromise,
  ok,
  type Embedder,
  type Embedding,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, embeddingModel, mapped, statusFailure, unreachable } from './failure';

/** Sends one HTTP request; edgard passes fetch, tests a fake. */
type Send = (url: string, init: RequestInit) => Promise<Response>;

const endpoint = 'https://api.openai.com/v1/embeddings';

/** How many numbers each vector keeps of the model's 3072: the smallest size that kept every right answer in the top ten when it was measured. */
const dimensions = 1024;

/** The name vectors are stored under, which holds their length, so vectors of two lengths never compare. */
const storedModel = `${embeddingModel}@${dimensions}`;

/** The most UTF-8 bytes of a text that are embedded, so it always fits the model's 8,192 tokens: no token is shorter than a byte. */
const maximumBytes = 8_191;

const answer = z.object({
  data: z.tuple([z.object({ embedding: z.array(z.number()).length(dimensions) })]),
  usage: z.object({ total_tokens: z.int().nonnegative() }).optional().catch(undefined),
});

/**
 * Cuts a text to the longest start that fits, never inside a character.
 * @param text The text.
 * @returns The text, or its start.
 */
function fitting(text: string): string {
  const start = new TextEncoder().encode(text).subarray(0, maximumBytes);
  return new TextDecoder().decode(start, { stream: true });
}

/**
 * Embeds one text with the OpenAI embeddings API.
 * @param apiKey The API key; it never reaches an error.
 * @param send Sends the request.
 * @param text The text.
 * @param signal Cancels the request.
 * @returns The embedding, or the classified failure.
 */
async function embedWith(
  apiKey: string,
  send: Send,
  text: string,
  signal: AbortSignal,
): Promise<Result<Embedding, ProviderError>> {
  const request: RequestInit = {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: embeddingModel, input: fitting(text), dimensions }),
    signal,
  };
  const sent = await fromPromise(
    () => send(endpoint, request),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(mapped(unreachable, undefined, sent.error));
  const body = await fromPromise(
    (): Promise<unknown> => sent.value.json(),
    (thrown) => thrown,
  );
  if (!sent.value.ok)
    return err(statusFailure(sent.value.status, body.ok ? body.value : undefined));
  const parsed = answer.safeParse(body.ok ? body.value : undefined);
  if (!parsed.success) return err(mapped(badAnswer, undefined, { status: sent.value.status }));
  const { data, usage } = parsed.data;
  const tokens = usage === undefined ? {} : { tokens: usage.total_tokens };
  return ok({ model: storedModel, vector: data[0].embedding, ...tokens });
}

/**
 * Builds the OpenAI embedder; it sends nothing until `embed` is called.
 * @param apiKey The API key, read by the caller.
 * @param send Sends the request.
 * @returns The embedder.
 */
export function embedder(apiKey: string, send: Send): Embedder {
  return {
    model: storedModel,
    embed: (text, signal) => embedWith(apiKey, send, text, signal),
  };
}
