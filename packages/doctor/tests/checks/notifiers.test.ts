import { describe, expect, test } from 'bun:test';
import { ok, type ExtensionMount, type Notifier } from '@edgar/core';
import { checkNotifiers } from '../../src/checks/notifiers';

/**
 * Builds a notifier mount: a chat, or a mail list that may still name topics it no longer sends.
 * @param mountId The mount's id.
 * @param list Whether it is a mail list.
 * @param retired The topics its options name that send nothing any more.
 * @returns The mount.
 */
function mounted(
  mountId: string,
  list: boolean,
  retired: readonly string[] = [],
): Pick<ExtensionMount, 'mountId' | 'notifier'> {
  const send = async () => ok(undefined);
  const notifier: Notifier = {
    post: async () => ok({ thread: 'thread' }),
    find: async () => ok('absent'),
    retired,
    ...(list ? { personal: { channel: 'email', service: 'Mail', send } } : {}),
  };
  return { mountId, notifier: () => ok(notifier) };
}

describe('checkNotifiers', () => {
  test('says nothing without a notifier mount', () => {
    expect(checkNotifiers([{ mountId: 'logs', notifier: undefined }], {})).toEqual([]);
  });

  test('names the chat that posts threads and the mail lists for the admins, whatever the mount order', () => {
    expect(checkNotifiers([mounted('mail', true), mounted('team-chat', false)], {})).toEqual([
      {
        name: 'notifier',
        status: 'pass',
        detail: 'team-chat posts channels, threads and direct messages; mail mails the admins',
      },
    ]);
  });

  test('warns on a mount whose options name topics that send nothing any more, as the old default did', () => {
    const old = mounted('mail', true, ['pulls_ready', 'question', 'declined']);
    expect(checkNotifiers([mounted('team-chat', false), old], {})).toContainEqual({
      name: 'notifier',
      status: 'warn',
      detail:
        'The mail mount lists pulls_ready, question, declined, which it no longer sends: chat channels or one person get them.',
      fix: 'Remove pulls_ready, question, declined from the options of the mail mount.',
      code: 'error_notifier_topics_retired',
      mount: 'mail',
    });
  });

  test('warns that questions reach nobody when only mail lists are mounted', () => {
    expect(checkNotifiers([mounted('mail', true)], {})).toContainEqual({
      name: 'notifier',
      status: 'warn',
      detail:
        'No chat notifier is mounted, so questions, ready pull requests and their threads reach nobody.',
      fix: 'Mount a chat extension with its requests and questions channels.',
      code: 'error_notifier_no_chat',
    });
  });
});
