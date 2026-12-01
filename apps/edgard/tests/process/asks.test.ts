import {
  err,
  ok,
  problem,
  untrusted,
  type CardRequest,
  type Channel,
  type ChannelEvent,
  type ChatActor,
  type FiledCard,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { OutboxMessage } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import {
  askLines,
  askSubscriber,
  deliverAsk,
  takeAsk,
  titleOf,
  type ChannelAsk,
} from '../../src/process/asks';
import { createLogger } from '../../src/process/logger';

const thread = 'C0ASKS00001:1795701157.992089';

const card: FiledCard = { key: 'ENG-7', url: 'https://linear.app/example/issue/ENG-7' };

const broken: ProviderError = {
  ...problem(errors, 'error_question_closed', { question: 'q' }),
  retry: 'temporary',
  progress: 'refused',
  provider: 'linear',
  operation: 'issue.create',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Builds a message a person wrote.
 * @param text What they wrote.
 * @param who Their address and trust.
 * @param who.email Their address, if the chat shares it.
 * @param who.trust Whether they are on the team.
 * @param opens Whether it starts its thread.
 * @param id The message's own id.
 * @returns The event.
 */
function message(
  text: string,
  who: { readonly email?: string | undefined; readonly trust?: ChatActor['trust'] } = {},
  opens = true,
  id = thread,
): Extract<ChannelEvent, { readonly kind: 'message' }> {
  const actor: ChatActor = {
    id: 'U1',
    email: 'email' in who ? who.email : 'ana@example.com',
    trust: who.trust ?? 'team',
  };
  return { kind: 'message', text: untrusted(text), actor, thread, id, opens };
}

/**
 * Builds the ask dependencies over a start that answers as given, recording what was started, said and logged.
 * @param answer What the start answers.
 * @returns The dependencies and the records.
 */
function harness(answer: Result<void, string> = ok(undefined)) {
  const started: { readonly email: string; readonly ask: ChannelAsk }[] = [];
  const said: string[] = [];
  const lines: string[] = [];
  const dependencies = {
    mayAsk: async (email: string) => email !== 'vic@example.com',
    start: async (email: string, ask: ChannelAsk) => {
      started.push({ email, ask });
      return answer;
    },
    reply: async (to: string, text: string) => {
      said.push(`${to} ${text}`);
    },
    logger: createLogger((line) => {
      lines.push(line);
    }),
  };
  return { dependencies, started, said, lines };
}

describe('takeAsk', () => {
  test("starts a colleague's ask as a chat answer keyed by its message, carrying the card it files as work", async () => {
    const { dependencies, started, said } = harness();
    const ask = message('<@U0BOT00001> In the playground, add the uptime to the health check.');
    expect(await takeAsk(dependencies, ask)).toBe('accepted');
    expect(await takeAsk(dependencies, ask)).toBe('accepted');
    const [first, again] = started;
    expect(first?.ask.messageId).toMatch(uuid);
    expect(again?.ask.messageId).toBe(first?.ask.messageId ?? '');
    expect(first).toEqual({
      email: 'ana@example.com',
      ask: {
        messageId: first?.ask.messageId ?? '',
        text: 'In the playground, add the uptime to the health check.',
        channel: {
          thread,
          card: {
            key: `chat:${thread}`,
            title: 'In the playground, add the uptime to the health check.',
            body: 'In the playground, add the uptime to the health check.\n\nAsked in chat by ana@example.com.',
          },
        },
      },
    });
    expect(said[0]).toBe(`${thread} ${askLines.working}`);
  });

  test('cuts a long ask once, so its card and its answer carry the same words within their limits', async () => {
    const { dependencies, started } = harness();
    await takeAsk(dependencies, message(`<@U0BOT00001> ${'a'.repeat(12_000)}`));
    const ask = started[0]?.ask;
    expect(ask?.text).toHaveLength(4000);
    expect(ask?.channel.card.body).toBe(`${ask?.text ?? ''}\n\nAsked in chat by ana@example.com.`);
    expect(ask?.channel.card.body.length ?? 0).toBeLessThanOrEqual(10_000);
  });

  test('keys each mention in one thread by its own message', async () => {
    const { dependencies, started } = harness();
    await takeAsk(
      dependencies,
      message('fix the login', {}, true, 'C0ASKS00001:1795710000.000100'),
    );
    await takeAsk(
      dependencies,
      message('fix the logout', {}, true, 'C0ASKS00001:1795710002.000300'),
    );
    const ids = new Set(started.map((entry) => entry.ask.messageId));
    expect(ids.size).toBe(2);
  });

  test('tells an outsider or a person with no address that it answers only colleagues, and starts nothing', async () => {
    const { dependencies, started, said } = harness();
    const outcomes = [
      await takeAsk(dependencies, message('do it', { trust: 'outside' })),
      await takeAsk(dependencies, message('do it', { email: undefined })),
    ];
    expect(outcomes).toEqual(['refused', 'refused']);
    expect(started).toEqual([]);
    expect(said).toEqual([`${thread} ${askLines.outside}`, `${thread} ${askLines.outside}`]);
  });

  test('tells a colleague who is not an operator or admin to ask one, and starts nothing', async () => {
    const { dependencies, started, said } = harness();
    expect(await takeAsk(dependencies, message('do it', { email: 'vic@example.com' }))).toBe(
      'refused',
    );
    expect(started).toEqual([]);
    expect(said).toEqual([`${thread} ${askLines.role}`]);
  });

  test('leaves a reply under its own post alone, and asks what to do for a bare mention', async () => {
    const { dependencies, started, said } = harness();
    expect(await takeAsk(dependencies, message('thanks', {}, false))).toBe('refused');
    expect(await takeAsk(dependencies, message('<@U0BOT00001>  '))).toBe('refused');
    expect(started).toEqual([]);
    expect(said).toEqual([`${thread} ${askLines.empty}`]);
  });

  test('tells a colleague with no member row to sign in first, and says any other start failed, logging its code, never the ask', async () => {
    const unknown = harness(err('not_member'));
    expect(await takeAsk(unknown.dependencies, message('do it'))).toBe('refused');
    expect(unknown.said.at(-1)).toBe(`${thread} ${askLines.member}`);
    const failing = harness(err('error_chat_project_needed'));
    expect(await takeAsk(failing.dependencies, message('rotate the secret hunter2'))).toBe(
      'refused',
    );
    expect(failing.said.at(-1)).toBe(`${thread} ${askLines.unstarted}`);
    expect(failing.lines.join('\n')).toContain('error_chat_project_needed');
    expect(failing.lines.join('\n')).not.toContain('hunter2');
  });
});

const chat = '0195f0a0-0000-7000-8000-0000000000d1';

const request = { key: `chat:${thread}`, title: 'Fix the login', body: 'Fix it.' };

/**
 * Builds a claimed outbox row of an answered ask.
 * @param payload What the row keeps.
 * @param attempts The attempts it has spent, this one included.
 * @returns The row.
 */
function row(payload: Record<string, unknown>, attempts = 1): OutboxMessage {
  return {
    id: '7',
    subscriber: askSubscriber,
    runId: null,
    dedupeKey: 'reply:ui:m-1',
    payload: { thread, chat, text: 'Two runs failed.', work: false, card: request, ...payload },
    attempts,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.alloc(32) },
  };
}

/**
 * Builds the delivery of answered asks over a channel and a filing that answer as given, recording what was posted and filed.
 * @param options The channel's answer, the filing's answer or none for no tracker that files cards, and the web app's address.
 * @param options.sent What the channel answers.
 * @param options.filed What the filing answers, or none.
 * @param options.web The web app's address.
 * @param options.replied What reading the thread back answers.
 * @returns The delivery and the records.
 */
function delivery(
  options: {
    readonly sent?: Result<void, ProviderError>;
    readonly filed?: Result<FiledCard, ProviderError> | 'none';
    readonly web?: string;
    readonly replied?: Result<boolean, ProviderError>;
  } = {},
) {
  const posted: string[] = [];
  const filed: CardRequest[] = [];
  const operations: (string | undefined)[] = [];
  const read: string[] = [];
  const channel: Channel = {
    service: 'Slack',
    listen: async () => ok(undefined),
    reply: async (to, text, _signal, operationId) => {
      posted.push(`${to} ${text}`);
      operations.push(operationId);
      return options.sent ?? ok(undefined);
    },
    replied: async (to, operationId) => {
      read.push(`${to} ${operationId}`);
      return options.replied ?? ok(false);
    },
  };
  const answer = options.filed ?? ok(card);
  const file =
    answer === 'none'
      ? undefined
      : async (asked: CardRequest) => {
          filed.push(asked);
          return answer;
        };
  const dependencies = { channel, file, web: options.web };
  const signal = new AbortController().signal;
  const deliver = (message: OutboxMessage) => deliverAsk(dependencies, message, signal);
  return { deliver, posted, filed, operations, read };
}

describe('deliverAsk', () => {
  test('posts the answer in the ask thread, ending with where to continue in the web app when its address is set', async () => {
    const linked = delivery({ web: 'https://edgar.example.com' });
    expect(await linked.deliver(row({}))).toEqual(ok(undefined));
    expect(linked.posted).toEqual([
      `${thread} Two runs failed.\n\nContinue in EDGAR: https://edgar.example.com/chat?thread=${chat}`,
    ]);
    const plain = delivery();
    await plain.deliver(row({}));
    expect([plain.posted, plain.filed]).toEqual([[`${thread} Two runs failed.`], []]);
  });

  test('files an ask for work as its card and says where it is', async () => {
    const { deliver, posted, filed } = delivery();
    expect(await deliver(row({ work: true }))).toEqual(ok(undefined));
    expect(filed).toEqual([request]);
    expect(posted).toEqual([
      `${thread} Filed ENG-7 and assigned it to myself - follow it there: ${card.url}`,
    ]);
  });

  test('says filing is not set up without a tracker, and that a filing failed for good, keeping its code and retry state', async () => {
    const unset = delivery({ filed: 'none' });
    expect(await unset.deliver(row({ work: true }))).toEqual(ok(undefined));
    expect(unset.posted).toEqual([`${thread} ${askLines.unset}`]);
    const refused = { ...broken, retry: 'permanent' } as const;
    const failing = delivery({ filed: err(refused) });
    expect(await failing.deliver(row({ work: true }))).toEqual(err(refused));
    expect(failing.posted).toEqual([`${thread} ${askLines.failed}`]);
  });

  test('hands back a filing that failed for now, saying nothing, so the outbox files the same card again, and says it failed on the last attempt', async () => {
    const again = delivery({ filed: err(broken) });
    expect(await again.deliver(row({ work: true }))).toEqual(err(broken));
    expect(again.posted).toEqual([]);
    const spent = delivery({ filed: err(broken) });
    expect(await spent.deliver(row({ work: true }, 10))).toEqual(err(broken));
    expect(spent.posted).toEqual([`${thread} ${askLines.failed}`]);
  });

  test('hands back a post that failed, so the outbox tries it again, and refuses a row it cannot read for good', async () => {
    const { deliver } = delivery({ sent: err(broken) });
    expect(await deliver(row({}))).toEqual(err(broken));
    expect(await deliver(row({ thread: 7 }))).toMatchObject({
      ok: false,
      error: { code: 'error_chat_ask_invalid', retry: 'permanent' },
    });
  });

  test('posts a first try without reading the thread back, carrying the message as its operation', async () => {
    const first = delivery({ replied: ok(true) });
    expect(await first.deliver(row({}))).toEqual(ok(undefined));
    expect([first.read, first.operations]).toEqual([[], ['ask:7']]);
  });

  test('reads a message sent again back first, and posts nothing when its reply already landed', async () => {
    const landed = delivery({ replied: ok(true) });
    expect(await landed.deliver(row({ work: true }, 2))).toEqual(ok(undefined));
    expect([landed.read, landed.posted, landed.filed]).toEqual([[`${thread} ask:7`], [], []]);
    const missing = delivery({ replied: ok(false) });
    expect(await missing.deliver(row({}, 2))).toEqual(ok(undefined));
    expect(missing.posted).toEqual([`${thread} Two runs failed.`]);
  });

  test('hands back a read-back that failed, posting nothing, so the outbox tries again', async () => {
    const { deliver, posted } = delivery({ replied: err(broken) });
    expect(await deliver(row({}, 2))).toEqual(err(broken));
    expect(posted).toEqual([]);
  });

  test('skips an answer when no channel is mounted', async () => {
    const signal = new AbortController().signal;
    const none = { channel: undefined, file: undefined, web: undefined };
    expect(await deliverAsk(none, row({}), signal)).toEqual(ok('skipped'));
  });
});

describe('titleOf', () => {
  test('drops the mentions, joins the lines and cuts a long ask to 80 characters', () => {
    expect(titleOf('<@U0BOT00001>\nfix   the\nlogin')).toBe('fix the login');
    const long = titleOf(`<@U0BOT00001> ${'word '.repeat(40)}`);
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});
