import type { ErrorCatalog } from '@edgar/core';

/** Every failure the github extension returns, by code. */
export const errors = {
  error_github_unauthenticated: {
    kind: 'unauthenticated',
    description: 'GitHub refused the token for #{operation}.',
    fix: 'Set GITHUB_TOKEN to a valid token that has not expired; for a mount that signs in as a GitHub App, check GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_INSTALLATION_ID.',
  },
  error_github_app_refused: {
    kind: 'unauthenticated',
    description: 'GitHub refused the GitHub App sign-in for #{operation}.',
    fix: 'Check that GITHUB_APP_ID is the id of the App and GITHUB_APP_PRIVATE_KEY is one of its private keys that is not revoked; generate a new key in the App settings if needed.',
  },
  error_github_app_key_invalid: {
    kind: 'invalid',
    description: 'GITHUB_APP_PRIVATE_KEY cannot sign the GitHub App sign-in.',
    fix: 'Set GITHUB_APP_PRIVATE_KEY to the RSA private key GitHub made for the App, as PEM text with its BEGIN and END lines.',
  },
  error_github_installation_missing: {
    kind: 'not_found',
    description: 'GitHub found no installation of the App for #{operation}.',
    fix: 'Install the App on the account that owns the repositories, then set GITHUB_APP_INSTALLATION_ID to the id of that installation.',
  },
  error_github_installation_suspended: {
    kind: 'denied',
    description: 'GitHub refused #{operation}: the installation of the App is suspended.',
    fix: 'Unsuspend the installation in the account settings under GitHub Apps, or install the App again and update GITHUB_APP_INSTALLATION_ID.',
  },
  error_github_denied: {
    kind: 'denied',
    description: 'The GitHub token may not run #{operation}.',
    fix: 'Give the token, or the App installation, access to the repository and the permission #{operation} needs, such as Checks for checks.* or Issues for issues.*.',
  },
  error_github_rerun_not_permitted: {
    kind: 'denied',
    description:
      'The GitHub App may not rerun check #{check}: its installation has no write on #{permission}.',
    fix: 'Nothing to do: EDGAR runs the checks again with an empty commit on its own branch. To rerun one check alone, grant the App that write.',
  },
  error_github_alerts_denied: {
    kind: 'denied',
    description:
      'GitHub refused #{operation}: Dependabot alerts are off for the repository, or the token may not read them.',
    fix: 'Turn on Dependabot alerts in the repository settings, under Code security, and give the token read access to Dependabot alerts (the security_events scope on a classic token).',
  },
  error_github_rate_limited: {
    kind: 'rate_limited',
    description: 'GitHub rate limited #{operation} until #{reset}.',
    fix: 'Wait until #{reset}; poll less often if this repeats.',
  },
  error_github_not_found: {
    kind: 'not_found',
    description: 'GitHub found nothing for #{operation}.',
    fix: 'Check the repository name and that the token can see it.',
  },
  error_github_invalid: {
    kind: 'invalid',
    description: 'GitHub refused #{operation} as invalid.',
    fix: 'Check the labels and states the write names exist in the repository.',
  },
  error_github_note_outside_diff: {
    kind: 'invalid',
    description:
      "GitHub refused #{operation}: a note is on a file or line outside the pull request's diff.",
    fix: 'Put each note on a line the pull request adds or keeps on its new side, or move that finding into the review text.',
  },
  error_github_unavailable: {
    kind: 'unavailable',
    description: 'GitHub did not answer #{operation}.',
    fix: 'Wait and let the poll try again; check the GitHub status page if it lasts.',
  },
  error_github_redirected: {
    kind: 'rejected',
    description: 'GitHub answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check the repository was not renamed or moved, and that no proxy between Edgar and api.github.com redirects calls; then fix the repository name in the configuration.',
  },
  error_github_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_github_bad_answer: {
    kind: 'internal',
    description: 'GitHub answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the GitHub API may have changed.',
  },
  error_github_unexpected: {
    kind: 'internal',
    description:
      'GitHub answered #{operation} with status #{status}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_github_target_invalid: {
    kind: 'invalid',
    description: '#{target} does not name a GitHub issue as owner/name#number.',
    fix: 'Report it; the write was queued for something that is not a GitHub issue.',
  },
  error_github_desired_invalid: {
    kind: 'invalid',
    description: 'The #{slot} write for #{target} holds a value GitHub cannot take.',
    fix: 'Report it; the step that queued the write sent a bad value.',
  },
  error_github_alert_unknown: {
    kind: 'invalid',
    description: '#{target} is not a Dependabot alert of a repository this mount reads.',
    fix: 'Nothing was dismissed; dismiss the alert on GitHub by hand, or add its repository to the mount.',
  },
  error_github_alert_changed: {
    kind: 'conflict',
    description:
      'Dependabot alert #{alert} changed after the person decided to dismiss it, so Edgar left it open.',
    fix: 'Read the alert on GitHub; if it should still be dismissed, ask Edgar again or dismiss it there.',
  },
  error_github_conflict: {
    kind: 'conflict',
    description:
      'GitHub refused #{operation}: the branch or pull request changed since Edgar read it.',
    fix: 'Read the branch again and redo the step from its new head; someone may have pushed to it.',
  },
  error_github_name_invalid: {
    kind: 'rejected',
    description: '#{value} is not a valid GitHub #{what} for #{operation}.',
    fix: 'Report it; the step passed a #{what} GitHub does not allow, so nothing was sent.',
  },
  error_github_checks_incomplete: {
    kind: 'internal',
    description: 'Commit #{sha} has more check runs than Edgar reads.',
    fix: 'Look at the checks on GitHub by hand; Edgar does not count the commit as passed.',
  },
  error_github_readback_incomplete: {
    kind: 'internal',
    description:
      'Too many comments arrived on #{target} since the write was queued to read them all back.',
    fix: 'Check the issue by hand and settle the write in the outbox.',
  },
} as const satisfies ErrorCatalog;
