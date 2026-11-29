import type { ErrorCatalog } from '@edgar/core';

/** Every failure the aikido extension returns, by code. */
export const errors = {
  error_aikido_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Aikido refused the client credentials or the access token for #{operation}.',
    fix: 'Set AIKIDO_CLIENT_ID and AIKIDO_CLIENT_SECRET to a REST API client that has not been deleted, and check the region option.',
  },
  error_aikido_denied: {
    kind: 'denied',
    description: 'The Aikido client may not run #{operation}.',
    fix: 'Give the REST API client the issues:read permission in Aikido.',
  },
  error_aikido_write_refused: {
    kind: 'denied',
    description: 'The Aikido client may not write, so #{operation} was not done.',
    fix: 'Give the REST API client the issues:write permission in Aikido, or set upstream = false on the mount.',
  },
  error_aikido_item_unknown: {
    kind: 'invalid',
    description: 'Item #{target} is not an Aikido issue group or a project of one.',
    fix: 'Report it with the logged cause; only items the aikido feeder wrote can be closed in Aikido.',
  },
  error_aikido_group_changed: {
    kind: 'conflict',
    description:
      'Aikido issue group #{group} has an issue first found after the person decided, so the group was left open.',
    fix: 'Look at the group in Aikido, then ask again: the new issue was not part of the decision.',
  },
  error_aikido_group_too_large: {
    kind: 'rejected',
    description:
      'Aikido issue group #{group} has more than #{limit} open issues, more than EDGAR reads before it ignores them.',
    fix: 'Ignore the issues in Aikido.',
  },
  error_aikido_rate_limited: {
    kind: 'rate_limited',
    description: 'Aikido rate limited #{operation} until #{reset}.',
    fix: 'Wait until #{reset}; poll less often if this repeats, since Aikido allows 20 calls a minute per workspace.',
  },
  error_aikido_invalid: {
    kind: 'invalid',
    description: 'Aikido refused #{operation} as invalid.',
    fix: 'Report it with the logged cause; the request Edgar sent no longer matches the Aikido API.',
  },
  error_aikido_not_found: {
    kind: 'not_found',
    description: 'Aikido found nothing for #{operation}.',
    fix: 'Check the region option: an account lives in one region only.',
  },
  error_aikido_unavailable: {
    kind: 'unavailable',
    description: 'Aikido did not answer #{operation}.',
    fix: 'Wait and let the feed try again; check the Aikido status page if it lasts.',
  },
  error_aikido_redirected: {
    kind: 'rejected',
    description: 'Aikido answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check the region option, and that no proxy between Edgar and Aikido redirects calls.',
  },
  error_aikido_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_aikido_bad_answer: {
    kind: 'internal',
    description: 'Aikido answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Aikido API may have changed.',
  },
  error_aikido_unexpected: {
    kind: 'internal',
    description:
      'Aikido answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
} as const satisfies ErrorCatalog;
