import { AccessSection } from '@edgar/configuration';
import {
  err,
  memberId,
  ok,
  problem,
  runId,
  untrusted,
  type Channel,
  type ChannelEvent,
  type ChatActor,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import type { Handler } from '../../src/http/pipeline';
import { askLines } from '../../src/process/asks';
import { createLogger } from '../../src/process/logger';
import { hearReplies, mayAsk, openSocket, replyHandler } from '../../src/process/replies';

const member = memberId.parse('019ac8a0-0000-7000-8000-00000000000a');

const run = runId.parse('019ac8a0-0000-7000-8000-00000000000b');

const chat = '019ac8a0-0000-7000-8000-00000000000d';

const access = AccessSection.parse({
  default_role: 'none',
  grants: [
    { email: 'ana@example.com', role: 'operator' },
    { email: 'vic@example.com', role: 'none' },
  ],
});

/** The members the tests know, by email. */
const members = new Map([
  ['ana@example.com', member],
  ['vic@example.com', member],
]);

/**
 * Builds a reply handler whose answer route records each call, and the log lines it writes.
 * @param answered What the answer route answers.
 * @returns The handler, the recorded calls and the log lines.
 */
function harness(
  answered: Awaited<ReturnType<Handler<'questionsAnswer'>>> = ok({ runId: run, version: 3 }),
) {
  const calls: { readonly input: unknown; readonly email: string; readonly key: string }[] = [];
  const lines: string[] = [];
  const said: string[] = [];
  const asked: { readonly text: string; readonly thread: string; readonly key: string }[] = [];
  const logger = createLogger((line) => {
    lines.push(line);
  });
  const asks = {
    mayAsk: () => true,
    reply: async (thread: string, text: string) => {
      said.push(`${thread} ${text}`);
    },
    logger,
  };
  const handler = replyHandler(
    {
      access,
      memberOf: async (email) => ok(members.get(email)),
      answer: async (input, context) => {
        calls.push({ input, email: context.scope.email, key: context.scope.key });
        return answered;
      },
      ask: async (scope, input, channel) => {
        asked.push({ text: input.text, thread: channel?.thread ?? 'none', key: scope.key });
        return ok({ threadId: chat, messageId: input.messageId, runId: run, started: true });
      },
      asks,
      logger,
    },
    new AbortController().signal,
  );
  return { handler, calls, lines, said, asked };
}

/**
 * Builds a chat actor.
 * @param email Their address, if the chat shares it.
 * @param trust Whether they are on the team.
 * @returns The actor.
 */
function actor(email: string | undefined, trust: ChatActor['trust'] = 'team'): ChatActor {
  return { id: 'U1', email, trust };
}

/**
 * Builds an answer event.
 * @param who Who answered.
 * @param answer The option and text.
 * @returns The event.
 */
function answer(
  who: ChatActor,
  answer: { readonly optionId?: string; readonly text?: string } = { optionId: 'ship' },
): ChannelEvent {
  return {
    kind: 'answer',
    questionId: '019ac8a0-0000-7000-8000-00000000000c',
    optionId: answer.optionId,
    text: answer.text === undefined ? undefined : untrusted(answer.text),
    actor: who,
    thread: 'C1:1.0',
  };
}

describe('replyHandler', () => {
  test('answers a team member through the answer route, as the member their email names', async () => {
    const { handler, calls } = harness();
    const outcomes = [
      await handler(answer(actor('ana@example.com'))),
      await handler(answer(actor('ana@example.com'), { text: 'Ship it after the fix.' })),
    ];
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(calls).toEqual([
      {
        input: { questionId: '019ac8a0-0000-7000-8000-00000000000c', optionId: 'ship' },
        email: 'ana@example.com',
        key: member,
      },
      {
        input: {
          questionId: '019ac8a0-0000-7000-8000-00000000000c',
          text: 'Ship it after the fix.',
        },
        email: 'ana@example.com',
        key: member,
      },
    ]);
  });

  test('refuses an outsider, a person with no address, no member row or no role, and an unreadable answer, without answering', async () => {
    const { handler, calls, lines } = harness();
    const outcomes = [
      await handler(answer(actor('ana@example.com', 'outside'))),
      await handler(answer(actor(undefined))),
      await handler(answer(actor('new@example.com'))),
      await handler(answer(actor('vic@example.com'))),
      await handler(answer(actor('ana@example.com'), { text: '   ' })),
      await handler(answer(actor('ana@example.com'), {})),
    ];
    expect(outcomes).toEqual(Array.from({ length: 6 }, () => 'refused'));
    expect(calls).toEqual([]);
    expect(lines.join('\n')).not.toContain('ana@example.com');
  });

  test('refuses an answer the route refuses, such as a closed question', async () => {
    const closed = problem(errors, 'error_question_closed', { question: 'q' });
    const { handler, calls, lines } = harness(err(closed));
    expect(await handler(answer(actor('ana@example.com')))).toBe('refused');
    expect(calls).toHaveLength(1);
    expect(lines.join('\n')).toContain('error_question_closed');
  });

  test("starts a colleague's mention as a chat answer, as the member their email names, and tells one with no member row to sign in", async () => {
    const { handler, asked, said } = harness();
    const thread = 'C0ASKS00001:1795701157.992089';
    const mention = (email: string): ChannelEvent => ({
      kind: 'message',
      text: untrusted('<@U0BOT00001> Add the uptime to the health check.'),
      actor: actor(email),
      thread,
      id: thread,
      opens: true,
    });
    expect(await handler(mention('ana@example.com'))).toBe('accepted');
    expect(asked).toEqual([{ text: 'Add the uptime to the health check.', thread, key: member }]);
    expect(await handler(mention('new@example.com'))).toBe('refused');
    expect(asked).toHaveLength(1);
    expect(said).toEqual([
      `${thread} ${askLines.working}`,
      `${thread} ${askLines.working}`,
      `${thread} ${askLines.member}`,
    ]);
  });

  test('refuses approvals and replies under its own posts, and never rejects when the route throws', async () => {
    const { handler, calls } = harness();
    const thrower = replyHandler(
      {
        access,
        memberOf: async () => {
          throw new Error('a bug');
        },
        answer: async () => ok({ runId: run, version: 1 }),
        ask: async () => err(problem(errors, 'error_chat_member_only')),
        asks: {
          mayAsk: () => true,
          reply: async () => undefined,
          logger: createLogger(() => undefined),
        },
        logger: createLogger(() => undefined),
      },
      new AbortController().signal,
    );
    const who = actor('ana@example.com');
    const outcomes = [
      await handler({
        kind: 'approval',
        approvalId: 'a',
        version: 1,
        decision: 'approve',
        actor: who,
        thread: 't',
      }),
      await handler({
        kind: 'message',
        text: untrusted('hi'),
        actor: who,
        thread: 't',
        id: 't',
        opens: false,
      }),
      await thrower(answer(who)),
    ];
    expect(outcomes).toEqual(['refused', 'refused', 'refused']);
    expect(calls).toEqual([]);
  });
});

const stopped: ProviderError = {
  ...problem(errors, 'error_question_closed', { question: 'q' }),
  retry: 'permanent',
  progress: 'refused',
  provider: 'slack',
  operation: 'apps.connections.open',
  vendorCode: 'invalid_auth',
  target: undefined,
  cause: undefined,
};

describe('mayAsk', () => {
  test('lets an operator or admin of the workspace or of a project ask, and nobody else', () => {
    const grants = AccessSection.parse({
      default_role: 'viewer',
      grants: [
        { email: 'ana@example.com', role: 'operator' },
        { email: 'pat@example.com', role: 'viewer' },
        { email: 'pat@example.com', role: 'admin', project: 'web' },
        { email: 'vic@example.com', role: 'viewer' },
      ],
    });
    const who = ['ana@example.com', 'pat@example.com', 'vic@example.com', 'new@example.com'];
    expect(who.map((email) => mayAsk(grants, email))).toEqual([true, true, false, false]);
  });
});

describe('hearReplies', () => {
  test('does nothing without a channel', async () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    await hearReplies(undefined, async () => 'refused', new AbortController().signal, logger);
    expect(lines).toEqual([]);
  });

  test('listens until the signal aborts, handing each event to the handler', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const channel: Channel = {
      listen: async (handler, signal) => {
        const ended = new Promise<Result<void, ProviderError>>((resolve) => {
          signal.addEventListener('abort', () => {
            resolve(ok(undefined));
          });
        });
        seen.push(await handler(answer(actor('ana@example.com'))));
        return ended;
      },
      reply: async () => ok(undefined),
    };
    const hearing = hearReplies(
      channel,
      async () => 'accepted',
      controller.signal,
      createLogger(() => undefined),
    );
    controller.abort();
    await hearing;
    expect(seen).toEqual(['accepted']);
  });

  test('logs a listen that ends early with a failure once, by its code, and a rejected one without', async () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const signal = new AbortController().signal;
    const reply = async () => ok(undefined);
    await hearReplies(
      { listen: async () => err(stopped), reply },
      async () => 'refused',
      signal,
      logger,
    );
    await hearReplies(
      {
        listen: async () => {
          throw new Error('xapp-secret');
        },
        reply,
      },
      async () => 'refused',
      signal,
      logger,
    );
    const stops = lines.filter((line) => line.includes('slack replies stopped'));
    expect(stops).toHaveLength(2);
    expect(stops[0]).toContain('error_question_closed');
    expect(lines.join('\n')).not.toContain('xapp-secret');
  });
});

describe('openSocket', () => {
  test('passes text both ways and tells when the socket closes', async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (request, upgrading) =>
        upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
      websocket: {
        open: (socket) => {
          socket.send('hello');
        },
        message: (socket, message) => {
          socket.send(`echo ${String(message)}`);
          socket.close();
        },
      },
    });
    const got: string[] = [];
    const closed = new Promise<void>((resolve) => {
      const socket = openSocket(`ws://localhost:${String(server.port)}`, {
        message: (data) => {
          got.push(data);
          if (data === 'hello') socket.send('hi');
        },
        close: resolve,
      });
    });
    await closed;
    await server.stop(true);
    expect(got).toEqual(['hello', 'echo hi']);
  });
});
