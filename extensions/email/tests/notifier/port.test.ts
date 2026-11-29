import { describe, expect, test } from 'bun:test';
import { err, problem, Secret, type ExtensionState, type Logger, type Notice } from '@edgar/core';
import { mailSend } from '../../src/client/api';
import { errors } from '../../src/error';
import { emailNotifier, type EmailContext } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';
import { memoryState } from '../fixtures/state';

const question: Notice = {
  kind: 'question',
  card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
  question: 'Which way?',
};
const signal = new AbortController().signal;
const quiet: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const failed = err(problem(errors, 'error_email_unavailable', { operation: 'state' }));

/**
 * Builds the context of a notifier for two addresses.
 * @param fetch The fake fetcher.
 * @param state The mount's state.
 * @param log The mount's logger.
 * @returns The context.
 */
function contextOf(
  fetch: EmailContext['fetch'],
  state: ExtensionState,
  log: EmailContext['log'] = quiet,
): EmailContext {
  return {
    options: { to: ['team@example.com', 'lead@example.com'], on: ['question'] },
    environment: {
      SENDGRID_API_KEY: new Secret('SG.key'),
      EDGAR_EMAIL_FROM: 'edgar@example.com',
    },
    fetch,
    state,
    log,
  };
}

describe('emailNotifier', () => {
  test('sends one mail to every address, then finds it by its operation id', async () => {
    const fake = replay([answer(202, null)]);
    const memory = memoryState();
    const notifier = emailNotifier(contextOf(fake.fetch, memory.state));
    const delivery = { operationId: 'op-1', notice: question };
    expect(await notifier.find(delivery, signal)).toEqual({ ok: true, value: 'absent' });
    expect(await notifier.post(delivery, signal)).toEqual({ ok: true, value: { thread: 'op-1' } });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.url).toBe(mailSend);
    expect(fake.sent[0]?.body).toMatchObject({
      personalizations: [{ to: [{ email: 'team@example.com' }, { email: 'lead@example.com' }] }],
      from: { email: 'edgar@example.com', name: 'EDGAR' },
      subject: 'Question: ENG-1 - Fix it',
      content: [{ type: 'text/plain' }, { type: 'text/html' }],
      custom_args: { edgar_operation: 'op-1' },
    });
    expect(await notifier.find(delivery, signal)).toEqual({ ok: true, value: { thread: 'op-1' } });
  });

  test('sends nothing for a kind not in on, and still answers with the operation id', async () => {
    const fake = replay([]);
    const memory = memoryState();
    const notifier = emailNotifier(contextOf(fake.fetch, memory.state));
    const notice: Notice = { kind: 'declined', card: question.card, reason: 'No.' };
    expect(await notifier.post({ operationId: 'op-2', notice }, signal)).toEqual({
      ok: true,
      value: { thread: 'op-2' },
    });
    expect(fake.sent).toHaveLength(0);
    expect(memory.entries.size).toBe(0);
  });

  test('remembers nothing when SendGrid refuses the mail', async () => {
    const fake = replay([await fixture('errors/sender')]);
    const memory = memoryState();
    const notifier = emailNotifier(contextOf(fake.fetch, memory.state));
    const delivery = { operationId: 'op-3', notice: question };
    expect(await notifier.post(delivery, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_email_denied' },
    });
    expect(memory.entries.size).toBe(0);
    expect(await notifier.find(delivery, signal)).toEqual({ ok: true, value: 'absent' });
  });

  test('reads again and writes once more when another writer got there first', async () => {
    const memory = memoryState();
    let raced = false;
    const state: ExtensionState = {
      read: memory.state.read,
      write: async (key, value, version) => {
        if (!raced) {
          raced = true;
          await memory.state.write(key, ['op-0'], version);
        }
        return memory.state.write(key, value, version);
      },
    };
    const notifier = emailNotifier(contextOf(replay([answer(202, null)]).fetch, state));
    await notifier.post({ operationId: 'op-4', notice: question }, signal);
    expect(memory.entries.get('sent')?.value).toEqual(['op-0', 'op-4']);
  });

  test('keeps only the last 200 operation ids', async () => {
    const memory = memoryState();
    const older = Array.from({ length: 200 }, (_, index) => `op-old-${index}`);
    await memory.state.write('sent', older, null);
    const notifier = emailNotifier(contextOf(replay([answer(202, null)]).fetch, memory.state));
    await notifier.post({ operationId: 'op-5', notice: question }, signal);
    expect(memory.entries.get('sent')?.value).toEqual([...older.slice(1), 'op-5']);
  });

  test('still answers ok, and logs the code only, when the send cannot be remembered', async () => {
    const memory = memoryState();
    const state: ExtensionState = { read: memory.state.read, write: async () => failed };
    const warnings: string[] = [];
    const log = {
      ...quiet,
      warn: (message: string, fields?: Readonly<Record<string, unknown>>) =>
        warnings.push(`${message} ${JSON.stringify(fields)}`),
    };
    const notifier = emailNotifier(contextOf(replay([answer(202, null)]).fetch, state, log));
    expect(await notifier.post({ operationId: 'op-6', notice: question }, signal)).toEqual({
      ok: true,
      value: { thread: 'op-6' },
    });
    expect(warnings).toEqual(['email send not remembered {"code":"error_email_unavailable"}']);
  });

  test('answers a state read failure on find as an error', async () => {
    const state: ExtensionState = { read: async () => failed, write: async () => failed };
    const notifier = emailNotifier(contextOf(replay([]).fetch, state));
    expect(await notifier.find({ operationId: 'op-7', notice: question }, signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_email_state_unreadable',
        retry: 'temporary',
        vendorCode: 'error_email_unavailable',
      },
    });
  });
});
