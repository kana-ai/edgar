import type { ErrorCatalog } from '@edgar/core';

/** Every failure the vanta extension returns, by code. */
export const errors = {
  error_vanta_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Vanta refused the client credentials or the access token for #{operation}.',
    fix: "Set VANTA_CLIENT_ID and VANTA_CLIENT_SECRET to an API application whose secret was not rotated; another service minting tokens for the same application replaces Edgar's token.",
  },
  error_vanta_denied: {
    kind: 'denied',
    description: 'The Vanta application may not run #{operation}.',
    fix: 'Use a Manage Vanta API application that may request the vanta-api.all:read scope.',
  },
  error_vanta_write_refused: {
    kind: 'denied',
    description: 'Vanta will not let this application write, so #{operation} was not done.',
    fix: 'Let the Manage Vanta API application request the vanta-api.all:write scope in Vanta, or set upstream = false on the mount. EDGAR asks for write again with its next token, within the hour.',
  },
  error_vanta_test_too_large: {
    kind: 'rejected',
    description:
      'Test #{test} fails on more than #{limit} resources, more than EDGAR deactivates on one answer.',
    fix: 'Deactivate the resources in Vanta, or fix what the test reports.',
  },
  error_vanta_rate_limited: {
    kind: 'rate_limited',
    description: 'Vanta rate limited #{operation} until #{reset}.',
    fix: 'Let the feed back off; poll less often if this repeats, since Vanta allows 50 calls a minute.',
  },
  error_vanta_invalid: {
    kind: 'invalid',
    description: 'Vanta refused #{operation} as invalid.',
    fix: 'Report it with the logged cause; the request Edgar sent no longer matches the Vanta API.',
  },
  error_vanta_not_found: {
    kind: 'not_found',
    description: 'Vanta found nothing for #{operation}.',
    fix: 'Wait for the next poll; a test removed during a sweep is read again in the next one.',
  },
  error_vanta_unavailable: {
    kind: 'unavailable',
    description: 'Vanta did not answer #{operation}.',
    fix: 'Wait and let the feed try again; check the Vanta status page if it lasts.',
  },
  error_vanta_redirected: {
    kind: 'rejected',
    description: 'Vanta answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check that no proxy between Edgar and api.vanta.com redirects calls.',
  },
  error_vanta_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_vanta_bad_answer: {
    kind: 'internal',
    description: 'Vanta answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Vanta API may have changed.',
  },
  error_vanta_github_unauthenticated: {
    kind: 'unauthenticated',
    description: 'GitHub refused the token for #{operation}.',
    fix: "Set the vanta mount's GITHUB_TOKEN to a token that is not expired or revoked.",
  },
  error_vanta_github_denied: {
    kind: 'denied',
    description: 'GitHub will not let the token run #{operation}.',
    fix: 'Give the token read access to the pull requests of every repository of the owners of internalRepositories, and to their organization.',
  },
  error_vanta_github_not_found: {
    kind: 'not_found',
    description: 'GitHub found nothing for #{operation}.',
    fix: 'Check that each repository in internalRepositories exists and that the token can read it.',
  },
  error_vanta_github_invalid: {
    kind: 'invalid',
    description: 'GitHub refused #{operation} as invalid.',
    fix: 'Report it with the logged cause; the request Edgar sent no longer matches the GitHub API.',
  },
  error_vanta_github_rate_limited: {
    kind: 'rate_limited',
    description: 'GitHub rate limited #{operation}.',
    fix: 'Let the feed ask again on its next poll; the token shares its GitHub rate limit with anything else that uses it.',
  },
  error_vanta_github_unavailable: {
    kind: 'unavailable',
    description: 'GitHub did not answer #{operation}.',
    fix: 'Wait and let the feed ask again; check the GitHub status page if it lasts.',
  },
  error_vanta_github_bad_answer: {
    kind: 'internal',
    description: 'GitHub answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the GitHub API may have changed.',
  },
  error_vanta_github_unexpected: {
    kind: 'internal',
    description:
      'GitHub answered #{operation} with status #{status}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_vanta_unexpected: {
    kind: 'internal',
    description:
      'Vanta answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
} as const satisfies ErrorCatalog;
