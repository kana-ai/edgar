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

const answer = z.object({
  data: z.tuple([z.object({ embedding: z.array(z.number()).min(1) })]),
});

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
    body: JSON.stringify({ model: embeddingModel, input: text }),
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
  return ok({ model: embeddingModel, vector: parsed.data.data[0].embedding });
}

/**
 * Builds the OpenAI embedder; it sends nothing until `embed` is called.
 * @param apiKey The API key, read by the caller.
 * @param send Sends the request.
 * @returns The embedder.
 */
export function embedder(apiKey: string, send: Send): Embedder {
  return {
    model: embeddingModel,
    embed: (text, signal) => embedWith(apiKey, send, text, signal),
  };
}
