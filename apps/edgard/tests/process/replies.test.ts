import { AccessSection } from '@edgar/configuration';
import {
  err,
  fromPromise,
  memberId,
  ok,
  problem,
  runId,
  untrusted,
  type Channel,
  type ChannelEvent,
  type ChatActor,
  type LiveQuestions,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import type { Handler } from '../../src/http/pipeline';
import { askLines } from '../../src/process/asks';
import { createLogger } from '../../src/process/logger';
import {
  refusalLines,
  refusedLine,
  hearReplies,
  mayAsk,
  openSocket,
  repliesWarning,
  replyHandler,
  type ReplyCare,
  type ReplyState,
} from '../../src/process/replies';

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
    mayAsk: async () => true,
    reply: async (thread: string, text: string) => {
      said.push(`${thread} ${text}`);
    },
    logger,
  };
  const handler = replyHandler(
    {
      access: async () => ok(access),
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

  test('tells the thread why it cannot take an answer from a colleague whose Slack address is no member, so the answer never vanishes', async () => {
    const { handler, said } = harness();
    const outcomes = [
      await handler(answer(actor('new@example.com'))),
      await handler(answer(actor('ana@example.com', 'outside'))),
      await handler(answer(actor(undefined))),
      await handler(answer(actor('ana@example.com'), { text: '   ' })),
    ];
    expect(outcomes).toEqual(['refused', 'refused', 'refused', 'refused']);
    expect(said).toEqual([
      `C1:1.0 ${refusalLines.not_member}`,
      `C1:1.0 ${refusalLines.outside}`,
      `C1:1.0 ${refusalLines.no_email}`,
      `C1:1.0 ${refusalLines.unreadable}`,
    ]);
    expect(said.join('\n')).not.toContain('new@example.com');
  });

  test('refuses an answer the route refuses, such as a closed question', async () => {
    const closed = problem(errors, 'error_question_closed', { question: 'q' });
    const { handler, calls, lines } = harness(err(closed));
    expect(await handler(answer(actor('ana@example.com')))).toBe('refused');
    expect(calls).toHaveLength(1);
    expect(lines.join('\n')).toContain('error_question_closed');
  });

  test("tells the answer's thread when its question is closed, and to answer the latest message while the run waits on a newer one", async () => {
    const closed = harness(err(problem(errors, 'error_question_closed', { question: 'q' })));
    const newer = harness(err(problem(errors, 'error_question_superseded', { question: 'q' })));
    const outcomes = [
      await closed.handler(answer(actor('ana@example.com'))),
      await newer.handler(answer(actor('ana@example.com'))),
    ];
    expect(outcomes).toEqual(['refused', 'refused']);
    const said = [closed.said, newer.said];
    expect(said).toEqual([
      [`C1:1.0 ${refusalLines.error_question_closed}`],
      [`C1:1.0 ${refusalLines.error_question_superseded}`],
    ]);
    expect(refusalLines.error_question_superseded).toContain('Answer the latest message');
  });

  test('tells the thread an option the question no longer offers, and that the question is still open for any other refusal', async () => {
    const gone = harness(
      err(problem(errors, 'error_answer_option_unknown', { question: 'q', option: 'o' })),
    );
    const other = harness(
      err(problem(errors, 'error_answer_unreadable', { question: 'q', options: 'o' })),
    );
    const outcomes = [
      await gone.handler(answer(actor('ana@example.com'))),
      await other.handler(answer(actor('ana@example.com'))),
    ];
    expect(outcomes).toEqual(['refused', 'refused']);
    expect([gone.said, other.said]).toEqual([
      [`C1:1.0 ${refusalLines.error_answer_option_unknown}`],
      [`C1:1.0 ${refusedLine}`],
    ]);
  });

  test("starts a colleague's mention as a chat answer, as the member their email names, and tells one with no member row to sign in", async () => {
    const { handler, asked, said } = harness();
    const thread = 'C0ASKS00001:1795701157.992089';
    const mention = (email: string): ChannelEvent => ({
      kind: 'message',
      text: untrusted('Add the uptime to the health check.'),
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

  test('refuses approvals and replies under its own posts', async () => {
    const { handler, calls } = harness();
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
    ];
    expect(outcomes).toEqual(['refused', 'refused']);
    expect(calls).toEqual([]);
  });

  test('rejects with what an answer or an ask threw, since a throw is a bug', async () => {
    const bug = new Error('a bug');
    const thrower = replyHandler(
      {
        access: async () => ok(access),
        memberOf: async () => {
          throw bug;
        },
        answer: async () => ok({ runId: run, version: 1 }),
        ask: async () => err(problem(errors, 'error_chat_member_only')),
        asks: {
          mayAsk: async () => true,
          reply: async () => undefined,
          logger: createLogger(() => undefined),
        },
        logger: createLogger(() => undefined),
      },
      new AbortController().signal,
    );
    const who = actor('ana@example.com');
    const ask: ChannelEvent = {
      kind: 'message',
      text: untrusted('fix the build'),
      actor: who,
      thread: 't',
      id: 't',
      opens: true,
    };
    const isBug = (thrown: unknown): boolean => thrown === bug;
    expect(await fromPromise(() => thrower(answer(who)), isBug)).toEqual({
      ok: false,
      error: true,
    });
    expect(await fromPromise(() => thrower(ask), isBug)).toEqual({ ok: false, error: true });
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

/** What the listener tells a channel of its questions. */
const live: LiveQuestions = async () => ok(new Map());

/**
 * Builds what the listener is cared for with: its log lines, its state, the outages it reported and the pauses it took; a pause aborts the signal once the listener has paused the given number of times.
 * @param controller Stops the listener.
 * @param pauses After how many pauses the listener is stopped.
 * @returns The care and what it recorded.
 */
function care(controller: AbortController, pauses: number) {
  const lines: string[] = [];
  const unwell: (string | undefined)[] = [];
  const well: string[] = [];
  const waited: number[] = [];
  const state: ReplyState = { service: 'Slack', stopped: false, code: undefined };
  const cared: ReplyCare = {
    logger: createLogger((line) => {
      lines.push(line);
    }),
    state,
    live,
    unwell: async (code) => {
      unwell.push(code);
    },
    well: async () => {
      well.push('heard again');
    },
    pause: async (milliseconds) => {
      waited.push(milliseconds);
      if (waited.length >= pauses) controller.abort();
    },
  };
  return { cared, lines, unwell, well, waited, state };
}

describe('hearReplies', () => {
  test('does nothing without a channel', async () => {
    const controller = new AbortController();
    const { cared, lines, state } = care(controller, 1);
    await hearReplies(undefined, async () => 'refused', controller.signal, cared);
    expect(lines).toEqual([]);
    expect(state.stopped).toBe(false);
  });

  test('listens until the signal aborts, handing each event to the handler and the channel what tells it which questions still wait', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const asked: (LiveQuestions | undefined)[] = [];
    const stopped: boolean[] = [];
    const { cared, unwell, waited } = care(controller, 1);
    const channel: Channel = {
      service: 'Slack',
      listen: async (handler, signal, _connected, given) => {
        asked.push(given);
        const ended = new Promise<Result<void, ProviderError>>((resolve) => {
          signal.addEventListener('abort', () => {
            resolve(ok(undefined));
          });
        });
        stopped.push(cared.state.stopped);
        seen.push(await handler(answer(actor('ana@example.com'))));
        return ended;
      },
      reply: async () => ok(undefined),
    };
    const hearing = hearReplies(channel, async () => 'accepted', controller.signal, cared);
    controller.abort();
    await hearing;
    expect([seen, stopped, unwell, waited]).toEqual([['accepted'], [false], [], []]);
    expect(asked).toEqual([live]);
  });

  test('listens again after a stop, waiting longer each time, and reports the outage once', async () => {
    const controller = new AbortController();
    const { cared, lines, unwell, waited, state } = care(controller, 3);
    let listens = 0;
    const channel: Channel = {
      service: 'Slack',
      listen: async () => {
        listens += 1;
        return err(stopped);
      },
      reply: async () => ok(undefined),
    };
    await hearReplies(channel, async () => 'refused', controller.signal, cared);
    expect(listens).toBe(3);
    expect(waited).toEqual([5000, 10_000, 20_000]);
    expect(unwell).toEqual(['error_question_closed']);
    expect(state).toEqual({ service: 'Slack', stopped: true, code: 'error_question_closed' });
    const stops = lines.filter((line) => line.includes('chat replies stopped'));
    expect(stops).toHaveLength(3);
    expect(stops[0]).toContain('error_question_closed');
  });

  test('listens again after a listen that throws, never logging what it threw', async () => {
    const controller = new AbortController();
    const { cared, lines, unwell } = care(controller, 2);
    const channel: Channel = {
      service: 'Slack',
      listen: async () => {
        throw new Error('xapp-secret');
      },
      reply: async () => ok(undefined),
    };
    await hearReplies(channel, async () => 'refused', controller.signal, cared);
    expect(unwell).toEqual([undefined]);
    expect(lines.filter((line) => line.includes('chat replies stopped'))).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('xapp-secret');
  });

  test('stays stopped until a listen connects again, then says once that it hears Slack again', async () => {
    const controller = new AbortController();
    const { cared, unwell, well, state } = care(controller, 5);
    const seen: boolean[] = [];
    let listens = 0;
    const channel: Channel = {
      service: 'Slack',
      listen: async (_handler, _signal, connected) => {
        listens += 1;
        if (listens === 1) return err(stopped);
        seen.push(state.stopped);
        connected?.();
        seen.push(state.stopped);
        connected?.();
        controller.abort();
        return ok(undefined);
      },
      reply: async () => ok(undefined),
    };
    await hearReplies(channel, async () => 'refused', controller.signal, cared);
    expect([seen, unwell, well]).toEqual([
      [true, false],
      ['error_question_closed'],
      ['heard again'],
    ]);
    expect(state).toEqual({ service: 'Slack', stopped: false, code: undefined });
  });

  test('waits at most ten minutes between listens', async () => {
    const controller = new AbortController();
    const { cared, waited } = care(controller, 12);
    const channel: Channel = {
      service: 'Slack',
      listen: async () => err(stopped),
      reply: async () => ok(undefined),
    };
    await hearReplies(channel, async () => 'refused', controller.signal, cared);
    expect(waited.at(-1)).toBe(600_000);
  });
});

describe('repliesWarning', () => {
  test('says nothing while listening or with no channel, and names the chat service and the code while stopped', () => {
    expect(repliesWarning({ service: 'Slack', stopped: false, code: undefined })).toBeUndefined();
    expect(repliesWarning({ service: 'Slack', stopped: true, code: 'error_slack_auth' })).toEqual(
      'Slack replies stopped (error_slack_auth); listening again on its own',
    );
    expect(repliesWarning({ service: 'Teamchat', stopped: true, code: 'error_chat_auth' })).toEqual(
      'Teamchat replies stopped (error_chat_auth); listening again on its own',
    );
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
