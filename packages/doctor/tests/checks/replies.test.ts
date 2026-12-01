import { describe, expect, test } from 'bun:test';
import { ok, type Channel, type ExtensionMount } from '@edgar/core';
import { checkReplies } from '../../src/checks/replies';

/** A channel that listens in a chat called Chat. */
const listening: Channel = {
  service: 'Chat',
  listen: async () => ok(undefined),
  reply: async () => ok(undefined),
};

/**
 * Builds a mount whose channel listens only when the variable LISTEN is set.
 * @param mountId The mount's id.
 * @returns The mount.
 */
function chat(mountId: string): Pick<ExtensionMount, 'mountId' | 'channel'> {
  return {
    mountId,
    channel: (context) => ok(context.environment['LISTEN'] === undefined ? undefined : listening),
  };
}

describe('checkReplies', () => {
  test('says nothing without a chat mount', () => {
    expect(checkReplies([{ mountId: 'mail', channel: undefined }], { LISTEN: '1' })).toEqual([]);
  });

  test('says chat replies are on with the first mount whose channel listens', () => {
    expect(checkReplies([chat('team-chat'), chat('second')], { LISTEN: '1' })).toEqual([
      {
        name: 'chat replies',
        status: 'pass',
        detail: 'on: a worker listens for answers in Chat',
        mount: 'team-chat',
      },
    ]);
  });

  test('warns on the first chat mount that replies are off when no channel listens', () => {
    expect(checkReplies([chat('team-chat'), chat('second')], {})).toEqual([
      {
        name: 'chat replies',
        status: 'warn',
        detail:
          'Chat replies are off: the team-chat mount does not listen with the variables it has, so Edgar cannot hear answers in chat.',
        fix: 'Set the variables the team-chat mount needs to listen, as its extension guide says.',
        code: 'error_chat_replies_off',
        mount: 'team-chat',
      },
    ]);
  });
});
