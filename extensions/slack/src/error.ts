import type { ErrorCatalog } from '@edgar/core';

/** Every failure the slack extension returns, by code. */
export const errors = {
  error_slack_unauthenticated: {
    kind: 'unauthenticated',
    description: 'Slack refused the bot token for #{operation}.',
    fix: 'Set SLACK_BOT_TOKEN to the bot token of an installed app; reinstall the app if it was revoked.',
  },
  error_slack_denied: {
    kind: 'denied',
    description: 'Slack does not let the bot run #{operation}.',
    fix: 'Invite the bot to the channel, check the channel is not archived, and give the app chat:write, channels:history, groups:history and users:read.email.',
  },
  error_slack_not_found: {
    kind: 'not_found',
    description: 'Slack found no channel or message for #{operation}.',
    fix: 'Use the channel id (the C... in its link), not its name, and check it still exists.',
  },
  error_slack_invalid: {
    kind: 'invalid',
    description: 'Slack refused #{operation} as invalid.',
    fix: 'Report it with the logged cause; Edgar sent a message Slack does not take.',
  },
  error_slack_rate_limited: {
    kind: 'rate_limited',
    description: 'Slack rate limited #{operation} until #{reset}.',
    fix: 'Wait until #{reset}; Edgar tries again on its own.',
  },
  error_slack_unavailable: {
    kind: 'unavailable',
    description: 'Slack did not answer #{operation}.',
    fix: 'Wait and let Edgar try again; check the Slack status page if it lasts.',
  },
  error_slack_redirected: {
    kind: 'rejected',
    description: 'Slack answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check that no proxy between Edgar and slack.com redirects calls.',
  },
  error_slack_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_slack_bad_answer: {
    kind: 'internal',
    description: 'Slack answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the Slack API may have changed.',
  },
  error_slack_unexpected: {
    kind: 'internal',
    description: 'Slack answered #{operation} with #{code}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_slack_thread_invalid: {
    kind: 'invalid',
    description: '#{thread} does not name a Slack thread as channel:timestamp.',
    fix: 'Report it; the update was queued for a thread no Slack post returned.',
  },
  error_slack_channel_unset: {
    kind: 'invalid',
    description: 'The slack mount names no #{option} channel to post #{notice} in.',
    fix: 'Set the #{option} option of the slack mount to a channel id, such as C0123456789.',
  },
  error_slack_nobody_to_ask: {
    kind: 'not_found',
    description:
      'Slack knows nobody to ask the question again in its thread, so nothing was posted.',
    fix: 'Nothing to post: put the question to the channel as a new question instead.',
  },
  error_slack_ask_unrecorded: {
    kind: 'unavailable',
    description:
      'Slack has the post in #{thread}, but Edgar could not record what it changes about the open ask there.',
    fix: 'Nothing to do: Edgar tries again, finds the post instead of posting again, and records the ask then.',
  },
  error_slack_reminders_unchecked: {
    kind: 'internal',
    description:
      'Edgar could not check the open asks for reminders this time and will try again at the next check.',
    fix: 'Report it; reading the open asks or looking up the people to remind broke.',
  },
  error_slack_app_token_unset: {
    kind: 'invalid',
    description: 'SLACK_APP_TOKEN is not set, so Edgar cannot hear answers in Slack.',
    fix: 'Create an app-level token with connections:write and set SLACK_APP_TOKEN to it (it starts with xapp-).',
  },
  error_slack_readback_incomplete: {
    kind: 'internal',
    description: 'Too many messages arrived in #{target} since the post to read them all back.',
    fix: 'Look in the channel by hand and settle the notice in the outbox.',
  },
} as const satisfies ErrorCatalog;
