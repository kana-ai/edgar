import { problem, type MappingRow, type ProviderError } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** The OpenAI embedding model memory uses. */
export const embeddingModel = 'text-embedding-3-small';

type MappedCode = Exclude<
  keyof typeof errors & `error_embedding_${string}`,
  'error_embedding_unexpected'
>;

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

/** A request that never got an answer. */
export const unreachable: MappingRow<MappedCode> = {
  code: 'error_embedding_unavailable',
  retry: 'temporary',
  progress: 'sent_without_answer',
};

/** An answer in a shape this does not expect. */
export const badAnswer: MappingRow<MappedCode> = {
  code: 'error_embedding_bad_answer',
  retry: 'permanent',
  progress: 'bad_answer',
};

const vendorError = z.object({
  error: z.object({ code: z.string().nullish(), type: z.string().nullish() }),
});

/**
 * Builds the provider error of one mapped failure; the vendor's message is dropped, as it can echo the key.
 * @param row The mapping row.
 * @param vendorCode The vendor's error code, when it sent one.
 * @param cause The original failure, without secrets.
 * @returns The provider error.
 */
export function mapped(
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
    target: embeddingModel,
    cause,
  };
}

/**
 * Classifies a failed HTTP answer through the mapping table; an unclassified status is permanent.
 * @param status The HTTP status.
 * @param body The answer's JSON, when it had any.
 * @returns The provider error.
 */
export function statusFailure(status: number, body: unknown): ProviderError {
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
    target: embeddingModel,
    cause,
  };
}
