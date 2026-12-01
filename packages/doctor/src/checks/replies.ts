import { guardedFetch, problem, type Environment, type ExtensionMount } from '@edgar/core';
import { errors } from '../error';
import { pass, warning, type Check } from '../report/check';

/**
 * Says whether a worker hears replies in chat, as edgard picks its channel: on with the first mount whose channel listens, a warning on the first chat mount when none does, since its settings leave listening off.
 * @param mounts The mounted extensions, when the configuration loaded.
 * @param environment The workspace's variables.
 * @returns No line without a chat mount; else a pass or a warning naming the mount.
 */
export function checkReplies(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'channel'>[],
  environment: Environment,
): readonly Check[] {
  const chats = mounts.filter((mount) => mount.channel !== undefined);
  const first = chats[0];
  if (first === undefined) return [];
  const context = { environment, fetch: guardedFetch([], fetch) };
  for (const mount of chats) {
    const built = mount.channel?.(context);
    if (built?.ok === true && built.value !== undefined)
      return [
        {
          ...pass('chat replies', `on: a worker listens for answers in ${built.value.service}`),
          mount: mount.mountId,
        },
      ];
  }
  const off = problem(errors, 'error_chat_replies_off', { mount: first.mountId });
  return [{ ...warning('chat replies', off), mount: first.mountId }];
}
