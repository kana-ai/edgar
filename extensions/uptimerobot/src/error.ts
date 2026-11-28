import type { ErrorCatalog } from '@edgar/core';

/** Every failure the uptimerobot extension returns, by code. */
export const errors = {
  error_uptimerobot_unauthenticated: {
    kind: 'unauthenticated',
    description: 'UptimeRobot refused the API key for #{operation}.',
    fix: 'Set UPTIMEROBOT_API_KEY to the read-only API key from the UptimeRobot integrations page; a regenerated key replaces the old one.',
  },
  error_uptimerobot_denied: {
    kind: 'denied',
    description: 'The UptimeRobot API key may not run #{operation}.',
    fix: 'Use the account read-only key, not a monitor-specific key, and check that the plan includes the incidents API.',
  },
  error_uptimerobot_rate_limited: {
    kind: 'rate_limited',
    description: 'UptimeRobot rate limited #{operation} until #{reset}.',
    fix: 'Wait until #{reset}; poll less often if this repeats, since the free plan allows 10 calls a minute.',
  },
  error_uptimerobot_invalid: {
    kind: 'invalid',
    description: 'UptimeRobot refused #{operation} as invalid.',
    fix: 'Report it with the logged cause; the request Edgar sent no longer matches the UptimeRobot API.',
  },
  error_uptimerobot_not_found: {
    kind: 'not_found',
    description: 'UptimeRobot found nothing for #{operation}.',
    fix: 'Check that the API key belongs to the account whose monitors you expect.',
  },
  error_uptimerobot_unavailable: {
    kind: 'unavailable',
    description: 'UptimeRobot did not answer #{operation}.',
    fix: 'Wait and let the feed try again; check the UptimeRobot status page if it lasts.',
  },
  error_uptimerobot_redirected: {
    kind: 'rejected',
    description: 'UptimeRobot answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check that no proxy between Edgar and api.uptimerobot.com redirects calls.',
  },
  error_uptimerobot_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_uptimerobot_bad_answer: {
    kind: 'internal',
    description: 'UptimeRobot answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the UptimeRobot API may have changed.',
  },
  error_uptimerobot_unexpected: {
    kind: 'internal',
    description:
      'UptimeRobot answered #{operation} with status #{status} and code #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_uptimerobot_position_invalid: {
    kind: 'invalid',
    description: 'The saved UptimeRobot feed position cannot be read.',
    fix: 'Reset the feed cursor; the next poll treats every monitor that is down as a new incident.',
  },
  error_uptimerobot_cursor_invalid: {
    kind: 'invalid',
    description: 'The UptimeRobot incident cursor cannot be read.',
    fix: 'Read again without a cursor; the read starts from the last day.',
  },
} as const satisfies ErrorCatalog;
