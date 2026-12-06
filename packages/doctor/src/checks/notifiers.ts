import {
  guardedFetch,
  problem,
  type Environment,
  type ExtensionMount,
  type Notifier,
} from '@edgar/core';
import { errors } from '../error';
import { pass, warning, type Check } from '../report/check';

/**
 * Says where notices go as edgard routes them: the first chat notifier posts channels, threads and direct messages, whatever the mount order, and each mail list mails the admins; a warning names a mount whose options list topics it no longer sends, another each channel the first chat leaves unset, and another says when no chat notifier is mounted.
 * @param mounts The mounted extensions, when the configuration loaded.
 * @param environment The workspace's variables.
 * @returns No line without a notifier mount; else a pass, and a warning per problem.
 */
export function checkNotifiers(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'notifier'>[],
  environment: Environment,
): readonly Check[] {
  const context = { environment, fetch: guardedFetch([], fetch) };
  const built = mounts.flatMap((mount) => {
    const notifier = mount.notifier?.(context);
    return notifier?.ok === true ? [{ mountId: mount.mountId, notifier: notifier.value }] : [];
  });
  if (built.length === 0) return [];
  const lists = built.filter(({ notifier }) => listed(notifier)).map(({ mountId }) => mountId);
  const chat = built.find(({ notifier }) => !listed(notifier));
  const retired = built.flatMap(({ mountId, notifier }) => {
    const topics = notifier.retired ?? [];
    if (topics.length === 0) return [];
    const found = problem(errors, 'error_notifier_topics_retired', {
      mount: mountId,
      topics: topics.join(', '),
    });
    return [{ ...warning('notifier', found), mount: mountId }];
  });
  if (chat === undefined)
    return [warning('notifier', problem(errors, 'error_notifier_no_chat')), ...retired];
  const mailed = lists.length === 0 ? '' : `; ${lists.join(', ')} mails the admins`;
  const posts = `${chat.mountId} posts channels, threads and direct messages${mailed}`;
  const unset = (chat.notifier.unset ?? []).map((option) => {
    const found = problem(errors, 'error_notifier_channel_unset', { mount: chat.mountId, option });
    return { ...warning('notifier', found), mount: chat.mountId };
  });
  return [pass('notifier', posts), ...unset, ...retired];
}

/**
 * Says whether a notifier is a mail list rather than a chat: its sender to one person sends email.
 * @param notifier The notifier.
 * @returns True for a mail list.
 */
function listed(notifier: Notifier): boolean {
  return notifier.personal?.channel === 'email';
}
