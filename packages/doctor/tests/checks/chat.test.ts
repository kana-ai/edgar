import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  type ExtensionMount,
  type Notifier,
  type PersonalAccount,
  type PersonalSender,
  type Problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkChatAccounts } from '../../src/checks/chat';

const workspace: Workspace = {
  root: '/nowhere',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const environment = { EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:1/edgar' };

const chatDown: ProviderError = {
  code: 'error_chat_unavailable',
  kind: 'unavailable',
  message: 'The chat service did not answer.',
  fix: 'Try again.',
  provider: 'chat',
  operation: 'lookup',
  target: undefined,
  retry: 'temporary',
  progress: 'not_sent',
  vendorCode: undefined,
  cause: undefined,
};

/**
 * Builds a notifier mount whose personal sender serves the given channel and, when given, looks people up.
 * @param channel The channel its personal sender serves.
 * @param lookup Finds a person by address, when the sender can.
 * @returns The mount.
 */
function mounted(
  channel: PersonalSender['channel'],
  lookup?: PersonalSender['lookup'],
): Pick<ExtensionMount, 'mountId' | 'notifier'> {
  const personal: PersonalSender = {
    channel,
    service: 'Chat',
    send: async () => ok(undefined),
    ...(lookup === undefined ? {} : { lookup }),
  };
  const notifier: Notifier = {
    post: async () => ok({ thread: 'thread' }),
    find: async () => ok('absent'),
    personal,
  };
  return { mountId: channel === 'chat' ? 'team-chat' : 'mail', notifier: () => ok(notifier) };
}

/**
 * Builds a lookup that finds the given addresses and nobody else, and records each address asked.
 * @param known The addresses it finds.
 * @returns The lookup and the addresses asked.
 */
function finds(known: readonly string[]) {
  const asked: string[] = [];
  const lookup = async (
    email: string,
  ): Promise<Result<PersonalAccount | undefined, ProviderError>> => {
    asked.push(email);
    return ok(known.includes(email) ? { user: `U-${email}`, handle: email } : undefined);
  };
  return { lookup, asked };
}

const unlinked = (emails: readonly string[] | undefined) => () => Promise.resolve(ok(emails));

describe('checkChatAccounts', () => {
  test('says nothing without a mounted chat extension, reading nobody', async () => {
    let read = false;
    const checks = await checkChatAccounts(workspace, [mounted('email')], environment, () => {
      read = true;
      return Promise.resolve(ok([]));
    });
    expect(checks).toEqual([]);
    expect(read).toBe(false);
  });

  test('skips when the chat extension cannot look people up', async () => {
    const checks = await checkChatAccounts(workspace, [mounted('chat')], environment, unlinked([]));
    expect(checks).toEqual([
      {
        name: 'chat accounts',
        status: 'skip',
        detail: 'the mounted chat extension cannot look people up',
      },
    ]);
  });

  test('skips until the database URL is set, and until edgard migrates the database', async () => {
    const mounts = [mounted('chat', finds([]).lookup)];
    expect(await checkChatAccounts(workspace, mounts, {}, unlinked([]))).toEqual([
      { name: 'chat accounts', status: 'skip', detail: 'skipped until the database URL is set' },
    ]);
    expect(await checkChatAccounts(workspace, mounts, environment, unlinked(undefined))).toEqual([
      {
        name: 'chat accounts',
        status: 'skip',
        detail: 'skipped until edgard applies the migrations, on its first start',
      },
    ]);
  });

  test('passes when the chat service finds every member with no linked account by their sign-in address', async () => {
    const { lookup, asked } = finds(['ada@example.com', 'grace@example.com']);
    const checks = await checkChatAccounts(
      workspace,
      [mounted('email'), mounted('chat', lookup)],
      environment,
      unlinked(['ada@example.com', 'grace@example.com']),
    );
    expect(checks).toEqual([
      {
        name: 'chat accounts',
        status: 'pass',
        detail: 'Chat finds every active member with no linked account',
        mount: 'team-chat',
      },
    ]);
    expect(asked.toSorted()).toEqual(['ada@example.com', 'grace@example.com']);
  });

  test('warns once for each member the chat service cannot find, with the command that links them', async () => {
    const { lookup } = finds(['grace@example.com']);
    const checks = await checkChatAccounts(
      workspace,
      [mounted('chat', lookup)],
      environment,
      unlinked(['ada@example.com', 'grace@example.com', 'linus@example.com']),
    );
    expect(checks).toEqual(
      ['ada@example.com', 'linus@example.com'].map((email) => ({
        name: 'chat accounts',
        status: 'warn',
        detail: `Chat finds nobody at ${email}, the address they sign in with, so notices show their name without a mention.`,
        fix: `Ask them for the address Chat knows them by, then run edgar members chat --email ${email} --quiet true --chat-email followed by that address.`,
        code: 'error_member_chat_unfound',
        mount: 'team-chat',
      })),
    );
  });

  test('says it could not check, and names nobody as not found, when the chat service fails', async () => {
    const lookup = async () => err(chatDown);
    const checks = await checkChatAccounts(
      workspace,
      [mounted('chat', lookup)],
      environment,
      unlinked(['ada@example.com']),
    );
    expect(checks).toEqual([
      {
        name: 'chat accounts',
        status: 'warn',
        detail: 'Could not check which members Chat finds: error_chat_unavailable.',
        fix: 'Run edgar doctor again once Chat answers.',
        code: 'error_chat_lookup_unavailable',
        mount: 'team-chat',
      },
    ]);
  });

  test('fails when the database cannot be read', async () => {
    const down: Problem = {
      code: 'error_database_unreachable',
      kind: 'unavailable',
      message: 'Down.',
      fix: 'Start it.',
    };
    const checks = await checkChatAccounts(
      workspace,
      [mounted('chat', finds([]).lookup)],
      environment,
      () => Promise.resolve(err([down])),
    );
    expect(checks).toMatchObject([{ name: 'chat accounts', status: 'fail', detail: 'Down.' }]);
  });
});
