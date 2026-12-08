import { afterEach, describe, expect, test, setSystemTime } from 'bun:test';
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
    options: { to: ['team@example.com', 'lead@example.com'], on: ['question'], personal: 'list' },
    environment: {
      SENDGRID_API_KEY: new Secret('SG.key'),
      EDGAR_EMAIL_FROM: 'edgar@example.com',
    },
    fetch,
    state,
    log,
  };
}

afterEach(() => {
  setSystemTime();
});

describe('emailNotifier and on', () => {
  test('mails a problem for the admins whatever on lists, also under the old default list', async () => {
    const fake = replay([answer(202, null)]);
    const context = contextOf(fake.fetch, memoryState().state);
    const notifier = emailNotifier({
      ...context,
      options: {
        to: ['team@example.com'],
        on: ['pulls_ready', 'question', 'declined'],
        personal: 'list',
      },
    });
    const feed: Notice = { kind: 'health', state: 'unhealthy', summary: 'The acme feed failed.' };
    await notifier.post({ operationId: 'op-s1', notice: feed }, signal);
    expect(fake.sent).toHaveLength(1);
  });

  test('names the topics its on list holds that send nothing any more', () => {
    const context = contextOf(replay([]).fetch, memoryState().state);
    const old = {
      to: ['team@example.com'],
      on: ['pulls_ready', 'question', 'declined', 'health'] as const,
      personal: 'list' as const,
    };
    expect(emailNotifier({ ...context, options: old }).retired).toEqual([
      'pulls_ready',
      'question',
      'declined',
    ]);
    const current = {
      to: ['team@example.com'],
      on: ['health'] as const,
      personal: 'list' as const,
    };
    expect(emailNotifier({ ...context, options: current }).retired).toEqual([]);
  });
});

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
      subject: 'Requires a human: ENG-1 - Fix it',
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

  test.each([
    ['a server fault', () => Promise.resolve(answer(500, null))],
    ['no answer', () => Promise.reject(new Error('socket hang up'))],
  ])(
    'counts a mail that may have gone after %s as sent, so a retry finds it',
    async (_case, fetch) => {
      const memory = memoryState();
      const notifier = emailNotifier(contextOf(fetch, memory.state));
      const delivery = { operationId: 'op-maybe', notice: question };
      expect(await notifier.post(delivery, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_email_unavailable', progress: 'sent_without_answer' },
      });
      expect(await notifier.find(delivery, signal)).toEqual({
        ok: true,
        value: { thread: 'op-maybe' },
      });
    },
  );

  test('fails for good when a mail that may have gone cannot be remembered, so no retry sends it twice', async () => {
    const memory = memoryState();
    const state: ExtensionState = { read: memory.state.read, write: async () => failed };
    const notifier = emailNotifier(contextOf(replay([answer(500, null)]).fetch, state));
    const delivery = { operationId: 'op-unkept', notice: question };
    expect(await notifier.post(delivery, signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_email_send_unrecorded',
        retry: 'permanent',
        progress: 'sent_without_answer',
      },
    });
  });

  test('remembers nothing when SendGrid rate-limits the mail, so a retry sends it', async () => {
    const memory = memoryState();
    const notifier = emailNotifier(
      contextOf(replay([await fixture('errors/ratelimited')]).fetch, memory.state),
    );
    const delivery = { operationId: 'op-limited', notice: question };
    expect(await notifier.post(delivery, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_email_rate_limited' },
    });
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

describe('emailNotifier personal sender', () => {
  test("mails a person's notice only to the list, naming the person, never to their own address, and finds it after", async () => {
    const fake = replay([answer(202, null)]);
    const notifier = emailNotifier(contextOf(fake.fetch, memoryState().state));
    const notice: Notice = {
      kind: 'health',
      state: 'unhealthy',
      summary: 'A run spent its budget.',
    };
    const delivery = { operationId: 'op-p0', notice };
    const to = { chatUser: undefined, email: 'ada@example.com' };
    expect(await notifier.personal?.send(delivery, to, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(fake.sent).toHaveLength(1);
    const body = fake.sent[0]?.body;
    expect(body).toMatchObject({
      personalizations: [{ to: [{ email: 'team@example.com' }, { email: 'lead@example.com' }] }],
    });
    expect(JSON.stringify(body)).not.toContain('{"email":"ada@example.com"}');
    expect(JSON.stringify(body)).toContain('"subject":"For ada@example.com: ');
    expect(await notifier.personal?.find?.(delivery, signal)).toEqual({ ok: true, value: true });
  });

  test("sends a person's notice to their own address only under personal self, whatever the mount's on list says, and finds it after", async () => {
    const fake = replay([answer(202, null)]);
    const context = contextOf(fake.fetch, memoryState().state);
    const notifier = emailNotifier({
      ...context,
      options: { ...context.options, personal: 'self' },
    });
    const notice: Notice = {
      kind: 'health',
      state: 'unhealthy',
      summary: 'A run spent its budget.',
    };
    const delivery = { operationId: 'op-p1', notice };
    const to = { chatUser: undefined, email: 'ada@example.com' };
    expect(await notifier.personal?.find?.(delivery, signal)).toEqual({ ok: true, value: false });
    expect(await notifier.personal?.send(delivery, to, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.body).toMatchObject({
      personalizations: [{ to: [{ email: 'ada@example.com' }] }],
    });
    expect(await notifier.personal?.find?.(delivery, signal)).toEqual({ ok: true, value: true });
  });
});
