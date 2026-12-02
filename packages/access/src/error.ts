import type { ErrorCatalog } from '@edgar/core';

/** Every failure the access package returns, by code. */
export const errors = {
  error_access_unauthenticated: {
    kind: 'unauthenticated',
    description: 'This request does not prove who sent it.',
    fix: 'Sign in through the workspace address, or run edgar login.',
  },
  error_access_refused: {
    kind: 'denied',
    description: 'This workspace refuses the request.',
    fix: 'Ask an Admin of this workspace for access.',
  },
  error_access_unavailable: {
    kind: 'unavailable',
    description: 'Access cannot be checked right now.',
    fix: 'Try again in a moment.',
  },
  error_access_unconfigured: {
    kind: 'unauthenticated',
    description: 'No extension that proves who sends a request is mounted.',
    fix: 'Mount an extension that provides authentication in edgar.config.ts.',
  },
  error_access_email_taken: {
    kind: 'conflict',
    description: '#{email} already belongs to another account of this workspace.',
    fix: 'Ask an Admin to archive the old member in Settings, then sign in again.',
  },
  error_access_member_unresolved: {
    kind: 'unavailable',
    description: 'The member changed while signing in.',
    fix: 'Send the request again.',
  },
  error_access_no_role: {
    kind: 'denied',
    description: '#{email} has no role in this workspace.',
    fix: 'Ask an Admin to add you in Settings.',
  },
  error_access_denied: {
    kind: 'denied',
    description: 'You are #{role} in #{place}; #{action} needs #{least} or above.',
    fix: 'Ask an Admin to give you the #{least} role in Settings.',
  },
  error_access_reserved_email: {
    kind: 'rejected',
    description: '#{email} uses a reserved domain that no person can sign in with.',
    fix: 'Sign in with your own work address.',
  },
  error_access_token_decision: {
    kind: 'denied',
    description:
      'A personal access token cannot take #{action}: a decision must come from the person, signed in to EDGAR.',
    fix: 'Answer or approve in the web console or in chat, signed in as yourself.',
  },
  error_access_local_decision: {
    kind: 'denied',
    description:
      'The local socket cannot take #{action}: a decision must come from a signed-in person.',
    fix: 'Answer or approve in the workspace, signed in as yourself.',
  },
} as const satisfies ErrorCatalog;
