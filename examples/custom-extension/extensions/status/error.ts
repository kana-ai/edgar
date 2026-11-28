import type { ErrorCatalog } from '@edgar/core';

/** Every failure the status page extension returns, by code. */
export const errors = {
  error_status_unavailable: {
    kind: 'unavailable',
    description: 'The status page did not answer #{operation} (status #{status}).',
    fix: 'Check that the status page is up; EDGAR tries again on the next poll.',
  },
  error_status_rejected: {
    kind: 'rejected',
    description: 'The status page refused #{operation} with status #{status}.',
    fix: 'Check the path option in edgar.config.ts.',
  },
  error_status_bad_answer: {
    kind: 'internal',
    description: 'The status page answered #{operation} with a body EDGAR cannot read.',
    fix: 'Check that the page serves the incidents JSON this extension reads.',
  },
  error_status_fetch_refused: {
    kind: 'internal',
    description: 'EDGAR refused to send #{operation}: its URL is not a declared host.',
    fix: 'Report it; the extension asked for a host it does not declare.',
  },
} as const satisfies ErrorCatalog;
