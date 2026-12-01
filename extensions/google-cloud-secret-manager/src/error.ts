import type { ErrorCatalog } from '@edgar/core';

/** Every failure the google-cloud-secret-manager extension returns, by code. */
export const errors = {
  error_google_secret_name_invalid: {
    kind: 'invalid',
    description:
      'The secret name is not projects/PROJECT/secrets/SECRET, with an optional /versions/NUMBER or /versions/latest.',
    fix: 'Name the secret by its full Secret Manager resource name, such as projects/acme-edgar/secrets/github-token.',
  },
  error_google_secret_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Google refused the service account token for #{operation}.',
    fix: 'Set GOOGLE_APPLICATION_CREDENTIALS_JSON to a valid service account key that has not been deleted or disabled.',
  },
  error_google_secret_denied: {
    kind: 'denied',
    description: 'The service account may not run #{operation}.',
    fix: 'Give the service account the Secret Manager Secret Accessor role (roles/secretmanager.secretAccessor) on the secret, and check the project in the name.',
  },
  error_google_secret_not_found: {
    kind: 'not_found',
    description: 'Secret Manager found no secret, no version or an empty value for #{operation}.',
    fix: 'Create the secret and add a version with its value, or fix the name.',
  },
  error_google_secret_version_disabled: {
    kind: 'not_found',
    description: 'The secret version that #{operation} asked for is disabled or destroyed.',
    fix: 'Enable the version in Secret Manager, or add a new version with the value.',
  },
  error_google_secret_invalid: {
    kind: 'invalid',
    description: 'Google refused #{operation} as invalid.',
    fix: 'Check the secret name; if it is right, report it with the logged cause.',
  },
  error_google_secret_rate_limited: {
    kind: 'rate_limited',
    description: 'Google rate limited #{operation}.',
    fix: 'Wait and read the secret again; raise the Secret Manager access quota if this repeats.',
  },
  error_google_secret_unavailable: {
    kind: 'unavailable',
    description: 'Google did not answer #{operation}.',
    fix: 'Wait and read the secret again; check the Google Cloud status page if it lasts.',
  },
  error_google_secret_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_google_secret_bad_answer: {
    kind: 'internal',
    description: 'Google answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Secret Manager API may have changed.',
  },
  error_google_secret_value_invalid: {
    kind: 'invalid',
    description: 'The value of the secret is #{reason}.',
    fix: 'Add a new version whose value is UTF-8 text of at most 64 KiB.',
  },
  error_google_secret_unexpected: {
    kind: 'internal',
    description:
      'Google answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
} as const satisfies ErrorCatalog;
