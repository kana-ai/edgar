import type { ErrorCatalog } from '@edgar/core';

/** Every failure the docker extension returns, by code. */
export const errors = {
  error_docker_unavailable: {
    kind: 'unavailable',
    description: 'The Docker log proxy at #{socket} did not answer #{operation}.',
    fix: 'Run edgar system install to create the read-only Docker log proxy, then check that #{socket} exists.',
  },
  error_docker_socket_denied: {
    kind: 'denied',
    description: 'Edgar may not open the Docker log proxy at #{socket} for #{operation}.',
    fix: 'Run edgar system install again so the user that runs Edgar can open #{socket}.',
  },
  error_docker_denied: {
    kind: 'denied',
    description: 'The Docker log proxy at #{socket} refused #{operation}.',
    fix: 'Make the proxy allow GET on /containers/json and /containers/{id}/logs; run edgar system install again.',
  },
  error_docker_invalid: {
    kind: 'invalid',
    description: 'Docker refused #{operation} through #{socket} as invalid.',
    fix: 'Check the containers filter in the docker options.',
  },
  error_docker_bad_answer: {
    kind: 'internal',
    description: 'Docker answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Docker Engine API may have changed.',
  },
  error_docker_unexpected: {
    kind: 'internal',
    description:
      'Docker answered #{operation} with status #{status}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_docker_cursor_invalid: {
    kind: 'invalid',
    description: 'The saved Docker log cursor cannot be read.',
    fix: 'Reset the feed cursor; the next read starts from the newest lines.',
  },
} as const satisfies ErrorCatalog;
