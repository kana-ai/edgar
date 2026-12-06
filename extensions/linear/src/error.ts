import type { ErrorCatalog } from '@edgar/core';

/** Every failure the linear extension returns, by code. */
export const errors = {
  error_linear_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Linear refused the API key for #{operation}.',
    fix: 'Set LINEAR_API_KEY to a valid personal API key from Linear settings.',
  },
  error_linear_denied: {
    kind: 'denied',
    description: 'The Linear API key may not run #{operation}.',
    fix: 'Use a key whose user can see and edit the configured teams.',
  },
  error_linear_rate_limited: {
    kind: 'rate_limited',
    description: 'Linear rate limited #{operation} until #{reset}.',
    fix: 'Wait until #{reset}; poll less often if this repeats.',
  },
  error_linear_invalid: {
    kind: 'invalid',
    description: 'Linear refused #{operation} as invalid.',
    fix: 'Check that the team keys, label and card in the configuration exist in Linear.',
  },
  error_linear_unavailable: {
    kind: 'unavailable',
    description: 'Linear did not answer #{operation}.',
    fix: 'Wait and let the poll try again; check the Linear status page if it lasts.',
  },
  error_linear_redirected: {
    kind: 'rejected',
    description: 'Linear answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check that no proxy between Edgar and api.linear.app redirects calls, and that the workspace was not moved.',
  },
  error_linear_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_linear_bad_answer: {
    kind: 'internal',
    description: 'Linear answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Linear API may have changed.',
  },
  error_linear_unexpected: {
    kind: 'internal',
    description:
      'Linear answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_linear_team_unknown: {
    kind: 'invalid',
    description: 'Linear has no team #{team} that the API key can see, to file a card in.',
    fix: 'Set the mount option teams to a Linear team key the API key can see, such as ENG; a card is filed in the first one.',
  },
  error_linear_assignee_unknown: {
    kind: 'invalid',
    description: 'Linear has no user #{assignee} that the API key can see, to assign a card to.',
    fix: 'Set the assignee to the email of a Linear user in the workspace, or leave it out to assign nobody.',
  },
  error_linear_state_unknown: {
    kind: 'invalid',
    description: 'The Linear team of #{target} has no state named #{state}.',
    fix: 'Use a state name the team has, such as In Progress.',
  },
  error_linear_label_unknown: {
    kind: 'invalid',
    description: 'Linear has no label named #{label} for #{target}.',
    fix: 'Create the label in Linear, or fix its name.',
  },
  error_linear_desired_invalid: {
    kind: 'invalid',
    description: 'The #{slot} write for #{target} holds a value Linear cannot take.',
    fix: 'Report it; the step that queued the write sent a bad value.',
  },
} as const satisfies ErrorCatalog;
