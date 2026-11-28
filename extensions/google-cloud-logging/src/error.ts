import type { ErrorCatalog } from '@edgar/core';

/** Every failure the google-cloud-logging extension returns, by code. */
export const errors = {
  error_google_logging_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Google refused the service account key for #{operation}.',
    fix: 'Set GOOGLE_APPLICATION_CREDENTIALS_JSON to a valid service account key that has not been deleted or disabled.',
  },
  error_google_logging_denied: {
    kind: 'denied',
    description: 'The service account may not run #{operation}.',
    fix: 'Give the service account the Logs Viewer role (roles/logging.viewer) on the project.',
  },
  error_google_logging_rate_limited: {
    kind: 'rate_limited',
    description: 'Google rate limited #{operation}.',
    fix: 'Wait and let the feed try again; poll less often if this repeats.',
  },
  error_google_logging_invalid: {
    kind: 'invalid',
    description: 'Google refused #{operation} as invalid.',
    fix: 'Check the filter in the google-cloud-logging options against the Logging query language.',
  },
  error_google_logging_not_found: {
    kind: 'not_found',
    description: 'Google found nothing for #{operation}.',
    fix: 'Check the projectId in the google-cloud-logging options.',
  },
  error_google_logging_unavailable: {
    kind: 'unavailable',
    description: 'Google did not answer #{operation}.',
    fix: 'Wait and let the feed try again; check the Google Cloud status page if it lasts.',
  },
  error_google_logging_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_google_logging_bad_answer: {
    kind: 'internal',
    description: 'Google answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Google API may have changed.',
  },
  error_google_logging_unexpected: {
    kind: 'internal',
    description:
      'Google answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_google_logging_credentials_invalid: {
    kind: 'invalid',
    description: 'GOOGLE_APPLICATION_CREDENTIALS_JSON is not a service account key Edgar can use.',
    fix: 'Set it to the whole JSON key file of a service account, as Google Cloud downloads it.',
  },
  error_google_logging_cursor_invalid: {
    kind: 'invalid',
    description: 'The saved Google Cloud Logging cursor cannot be read.',
    fix: 'Reset the feed cursor; the next read starts from the last few minutes.',
  },
} as const satisfies ErrorCatalog;
