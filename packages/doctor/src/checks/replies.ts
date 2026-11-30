import type { LoadedExtension } from '@edgar/configuration';
import { problem, type Environment } from '@edgar/core';
import { errors } from '../error';
import { pass, warning, type Check } from '../report/check';

/**
 * Says whether a worker hears replies in Slack: on when a Slack mount has its app token, a warning when it has none. Socket Mode splits events across every connection of one Slack app, so the token must be this install's own app.
 * @param extensions The mounted extensions, when the configuration loaded.
 * @param environment The workspace's variables.
 * @returns No line without a Slack mount; else a pass or a warning naming the first Slack mount.
 */
export function checkReplies(
  extensions: readonly LoadedExtension[],
  environment: Environment,
): readonly Check[] {
  const slack = extensions.find((extension) => extension.name === 'slack');
  if (slack === undefined) return [];
  const line: Check =
    (environment['SLACK_APP_TOKEN'] ?? '') === ''
      ? warning('slack replies', problem(errors, 'error_slack_replies_off'))
      : pass('slack replies', 'on: a worker listens for answers in Slack');
  return [{ ...line, mount: slack.mountId }];
}
