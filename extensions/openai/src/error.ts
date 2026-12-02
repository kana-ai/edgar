import type { ErrorCatalog } from '@edgar/core';

/** Every failure the openai extension returns, by code. */
export const errors = {
  error_embedding_invalid: {
    kind: 'invalid',
    description: 'The embedding provider refused the request as invalid.',
    fix: 'Shorten the text, or check the embedding model name.',
  },
  error_embedding_unauthenticated: {
    kind: 'unauthenticated',
    description: 'The embedding provider refused the API key.',
    fix: 'Set a valid OPENAI_API_KEY in the workspace .env.',
  },
  error_embedding_denied: {
    kind: 'denied',
    description: 'The API key may not use the embedding model.',
    fix: 'Give the key access to the embedding model, or use another key.',
  },
  error_embedding_quota: {
    kind: 'rejected',
    description: 'The embedding provider account has no quota left.',
    fix: 'Add credit or raise the quota of the provider account.',
  },
  error_embedding_rate_limited: {
    kind: 'rate_limited',
    description: 'The embedding provider is limiting requests.',
    fix: 'Wait and try again.',
  },
  error_embedding_unavailable: {
    kind: 'unavailable',
    description: 'The embedding provider could not be reached or failed.',
    fix: 'Try again later; recall still works by text search.',
  },
  error_embedding_bad_answer: {
    kind: 'internal',
    description: 'The embedding provider answered in a shape Edgar does not expect.',
    fix: 'Check the embedding model name; report the answer if it persists.',
  },
  error_embedding_unexpected: {
    kind: 'internal',
    description: 'The embedding provider answered with status #{status}.',
    fix: 'Try again; report the status if it persists.',
  },
} as const satisfies ErrorCatalog;
