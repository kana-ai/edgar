import type { ErrorCatalog } from '@edgar/core';

/** Every failure the screenshots extension returns, by code. */
export const errors = {
  error_screenshots_look_failed: {
    kind: 'unavailable',
    description: 'The pages of the #{copy} copy could not be looked at: #{reason}',
    fix: 'Check that the node and browser options name programs a session may run on this host, and read the logged output.',
  },
  error_screenshots_settings_invalid: {
    kind: 'invalid',
    description: 'What the project sets for its screenshots is not right: #{reason}',
    fix: 'Correct the [extensions.<mount>] table of the project, then run edgar doctor.',
  },
  error_screenshots_answer_invalid: {
    kind: 'internal',
    description: 'The program on the #{copy} copy left an answer that is not its own: #{reason}',
    fix: 'Run the card again; if it happens again, look at what the change does to its own pages.',
  },
} as const satisfies ErrorCatalog;
