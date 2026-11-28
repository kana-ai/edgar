import {
  err,
  fromPromise,
  ok,
  problem,
  type MappingRow,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import type { Embedder, Embedding } from './embedder';

/** The OpenAI embedding model memory uses. */
export const openAiEmbeddingModel = 'text-embedding-3-small';

/** Sends one HTTP request; the real one is fetch, tests pass a fake. */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

type MappedCode = Exclude<
  keyof typeof errors & `error_embedding_${string}`,
  'error_embedding_unexpected'
>;

const endpoint = 'https://api.openai.com/v1/embeddings';

const statusRows = {
  '400': { code: 'error_embedding_invalid', retry: 'permanent', progress: 'refused' },
  '401': { code: 'error_embedding_unauthenticated', retry: 'permanent', progress: 'refused' },
  '403': { code: 'error_embedding_denied', retry: 'permanent', progress: 'refused' },
  '404': { code: 'error_embedding_invalid', retry: 'permanent', progress: 'refused' },
  '429:insufficient_quota': {
    code: 'error_embedding_quota',
    retry: 'permanent',
    progress: 'refused',
  },
  '429': { code: 'error_embedding_rate_limited', retry: 'temporary', progress: 'refused' },
  '500': { code: 'error_embedding_unavailable', retry: 'temporary', progress: 'bad_answer' },
  '502': { code: 'error_embedding_unavailable', retry: 'temporary', progress: 'bad_answer' },
  '503': { code: 'error_embedding_unavailable', retry: 'temporary', progress: 'refused' },
  '504': {
    code: 'error_embedding_unavailable',
    retry: 'temporary',
    progress: 'sent_without_answer',
  },
} as const satisfies Record<string, MappingRow<MappedCode>>;

const rows: Readonly<Record<string, MappingRow<MappedCode> | undefined>> = statusRows;

const unreachable: MappingRow<MappedCode> = {
  code: 'error_embedding_unavailable',
  retry: 'temporary',
  progress: 'sent_without_answer',
};

const badAnswer: MappingRow<MappedCode> = {
  code: 'error_embedding_bad_answer',
  retry: 'permanent',
  progress: 'bad_answer',
};

const vendorError = z.object({
  error: z.object({ code: z.string().nullish(), type: z.string().nullish() }),
});

const answer = z.object({
  data: z.tuple([z.object({ embedding: z.array(z.number()).min(1) })]),
});

/**
 * Builds the provider error of one mapped failure; the vendor's message is dropped, as it can echo the key.
 * @param row The mapping row.
 * @param vendorCode The vendor's error code, when it sent one.
 * @param cause The original failure, without secrets.
 * @returns The provider error.
 */
function mapped(
  row: MappingRow<MappedCode>,
  vendorCode: string | undefined,
  cause: unknown,
): ProviderError {
  return {
    ...problem(errors, row.code),
    retry: row.retry,
    progress: row.progress,
    provider: 'openai',
    operation: 'embeddings.create',
    vendorCode,
    target: openAiEmbeddingModel,
    cause,
  };
}

/**
 * Classifies a failed HTTP answer through the mapping table; an unclassified status is permanent.
 * @param status The HTTP status.
 * @param body The answer's JSON, when it had any.
 * @returns The provider error.
 */
function statusFailure(status: number, body: unknown): ProviderError {
  const parsed = vendorError.safeParse(body);
  const vendor = parsed.success ? (parsed.data.error.code ?? undefined) : undefined;
  const cause = { status, type: parsed.success ? parsed.data.error.type : undefined };
  const row = rows[`${status}:${vendor ?? ''}`] ?? rows[String(status)];
  if (row !== undefined) return mapped(row, vendor, cause);
  return {
    ...problem(errors, 'error_embedding_unexpected', { status }),
    retry: 'permanent',
    progress: 'bad_answer',
    provider: 'openai',
    operation: 'embeddings.create',
    vendorCode: vendor,
    target: openAiEmbeddingModel,
    cause,
  };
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
    body: JSON.stringify({ model: openAiEmbeddingModel, input: text }),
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
  return ok({ model: openAiEmbeddingModel, vector: parsed.data.data[0].embedding });
}

/**
 * Builds the OpenAI embedder; it sends nothing until `embed` is called.
 * @param apiKey The API key, read from OPENAI_API_KEY by the caller.
 * @param send Sends the request; fetch unless a test passes a fake.
 * @returns The embedder.
 */
export function openAiEmbedder(
  apiKey: string,
  send: Send = (url, init) => fetch(url, init),
): Embedder {
  return {
    model: openAiEmbeddingModel,
    embed: (text, signal) => embedWith(apiKey, send, text, signal),
  };
}
