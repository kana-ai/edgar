import { describe, expect, test } from 'bun:test';
import { agentName, err, ok, runId, sessionId, stepId, type SessionId } from '@edgar/core';
import type { GuardAnswer, GuardRequest } from '../../src/admission/protocol';
import {
  edgarRuntime,
  runTurn,
  type LoopLimits,
  type LoopMessage,
  type LoopOptions,
  type ModelStep,
  type ToolCall,
} from '../../src/edgar/loop';
import type { ToolDescriptor } from '../../src/edgar/tools';
import { runtimeFailure } from '../../src/port/failure';
import type { RuntimeEvent, SessionSpec } from '../../src/port/types';
import { buildPrefix } from '../../src/prompt/prefix';
import { conformance, createdOn, fakeHost } from '../port/conformance';

const prefix = buildPrefix({ instructions: 'Work.', skills: [], tools: [], facts: {} });
const limits: LoopLimits = { toolCalls: 4, events: 100, bytes: 10_000, stallMilliseconds: 1_000 };
const allow = (): Promise<GuardAnswer> =>
  Promise.resolve({ decision: 'allow', clearedBy: 'policy', reason: 'policy allow' });

/**
 * Builds a model step.
 * @param text The text.
 * @param calls The calls.
 * @returns The step.
 */
function reply(text: string, calls: readonly ToolCall[] = []): ModelStep {
  return { text, calls };
}

/**
 * Builds a tool that records when it runs.
 * @param name The tool name.
 * @param readsOnly Whether it only reads.
 * @param log Where it records start and end.
 * @returns The tool.
 */
function recording(name: string, readsOnly: boolean, log: string[]): ToolDescriptor {
  return {
    name,
    readsOnly,
    irreversible: false,
    call: async (input) => {
      log.push(`start ${name}`);
      await Bun.sleep(5);
      log.push(`end ${name}`);
      return ok(JSON.stringify(input));
    },
  };
}

/**
 * Runs one turn over a scripted model.
 * @param script The model's answers in order.
 * @param overrides Loop options to replace.
 * @param signal Cancels the turn.
 * @returns The events and the conversation.
 */
async function play(
  script: readonly ModelStep[],
  overrides: Partial<LoopOptions> = {},
  signal = AbortSignal.timeout(5_000),
) {
  const answers = script.values();
  const options: LoopOptions = {
    prefix,
    model: () => Promise.resolve(ok(answers.next().value ?? reply('end'))),
    tools: [],
    admit: allow,
    limits,
    ...overrides,
  };
  const messages: LoopMessage[] = [{ role: 'user', content: 'go' }];
  const events: RuntimeEvent[] = [];
  for await (const event of runTurn(options, messages, signal)) events.push(event);
  return { events, messages, types: events.map((event) => event.type) };
}

const call = (callId: string, tool: string): ToolCall => ({
  callId,
  tool,
  input: { path: callId },
});

describe('our own runtime loop', () => {
  test('admits each call before it runs and journals the result', async () => {
    const order: string[] = [];
    const turn = await play([reply('', [call('c1', 'fs.read')]), reply('done')], {
      tools: [recording('fs.read', true, order)],
      admit: (request: GuardRequest) => {
        order.push(`admit ${request.callId}`);
        return allow();
      },
    });
    expect(order).toEqual(['admit c1', 'start fs.read', 'end fs.read']);
    expect(turn.types).toEqual([
      'tool.requested',
      'tool.decided',
      'tool.result',
      'model.text',
      'turn.ended',
    ]);
    expect(turn.events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'completed' });
    expect(turn.events[0]).toMatchObject({ type: 'tool.requested', summary: 'c1' });
  });

  test('a denied call never runs and the model sees the refusal', async () => {
    const order: string[] = [];
    const turn = await play([reply('', [call('c1', 'fs.edit')]), reply('ok')], {
      tools: [recording('fs.edit', false, order)],
      admit: () =>
        Promise.resolve({ decision: 'deny', clearedBy: 'policy', reason: 'policy deny' }),
    });
    expect([order, turn.types.includes('tool.result')]).toEqual([[], false]);
    expect(turn.messages).toContainEqual({
      role: 'tool',
      callId: 'c1',
      content: 'denied: policy deny',
      failed: true,
    });
  });

  test('a call id is admitted once per turn and an unknown tool is denied without asking', async () => {
    const asked: string[] = [];
    const turn = await play(
      [reply('', [call('c1', 'fs.read')]), reply('', [call('c1', 'fs.read'), call('c2', 'nope')])],
      {
        tools: [recording('fs.read', true, [])],
        admit: (request) => {
          asked.push(request.callId);
          return allow();
        },
      },
    );
    expect(asked).toEqual(['c1']);
    expect(
      turn.events.filter((event) => event.type === 'tool.decided').map((event) => event.decision),
    ).toEqual(['allow', 'deny', 'deny']);
  });

  test.each([
    [true, ['start a', 'start b', 'end a', 'end b']],
    [false, ['start a', 'end a', 'start b', 'end b']],
  ])('runs calls in parallel only when all read only (%p)', async (readsOnly, expected) => {
    const order: string[] = [];
    await play([reply('', [call('c1', 'a'), call('c2', 'b')])], {
      tools: [recording('a', true, order), recording('b', readsOnly, order)],
    });
    expect(order).toEqual(expected);
  });

  test('runs at most eight read-only calls of one step at once, and answers every one', async () => {
    const running = { now: 0, most: 0 };
    const counting: ToolDescriptor = {
      name: 'a',
      readsOnly: true,
      irreversible: false,
      call: async () => {
        running.now += 1;
        running.most = Math.max(running.most, running.now);
        await Bun.sleep(2);
        running.now -= 1;
        return ok('done');
      },
    };
    const calls = Array.from({ length: 20 }, (_, index) => call(`c${index}`, 'a'));
    const turn = await play([reply('', calls)], {
      tools: [counting],
      limits: { ...limits, toolCalls: 20 },
    });
    expect(running.most).toBe(8);
    expect(
      turn.events.flatMap((event) => (event.type === 'tool.result' ? [event.status] : [])),
    ).toEqual(Array.from({ length: 20 }, () => 'ok'));
  });

  test('read-only calls still running at the stall time end unknown, and the rest do not run', async () => {
    const hanging: ToolDescriptor = {
      name: 'a',
      readsOnly: true,
      irreversible: false,
      call: () => new Promise(() => undefined),
    };
    const calls = Array.from({ length: 10 }, (_, index) => call(`c${index}`, 'a'));
    const turn = await play([reply('', calls)], {
      tools: [hanging],
      limits: { ...limits, toolCalls: 10, stallMilliseconds: 20 },
    });
    expect(
      turn.events.flatMap((event) => (event.type === 'tool.result' ? [event.status] : [])),
    ).toEqual([
      ...Array.from({ length: 8 }, (): 'outcome_unknown' => 'outcome_unknown'),
      'error',
      'error',
    ]);
    expect(turn.messages.filter((message) => message.role === 'tool')).toHaveLength(10);
    expect(turn.events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'completed' });
  });

  test('a cancel during read-only calls runs no call after it', async () => {
    const controller = new AbortController();
    const cancelling: ToolDescriptor = {
      name: 'a',
      readsOnly: true,
      irreversible: false,
      call: () => {
        controller.abort();
        return new Promise(() => undefined);
      },
    };
    const calls = Array.from({ length: 10 }, (_, index) => call(`c${index}`, 'a'));
    const turn = await play(
      [reply('', calls)],
      { tools: [cancelling], limits: { ...limits, toolCalls: 10 } },
      controller.signal,
    );
    expect(
      turn.events.flatMap((event) => (event.type === 'tool.result' ? [event.status] : [])),
    ).toEqual(['outcome_unknown', ...Array.from({ length: 9 }, (): 'error' => 'error')]);
    expect(turn.events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'cancelled' });
  });

  test.each([
    ['toolCalls', 2, 'completed'],
    ['toolCalls', 1, 'failed'],
    ['events', 7, 'completed'],
    ['events', 6, 'failed'],
    ['bytes', 14, 'completed'],
    ['bytes', 13, 'output_incomplete'],
  ] as const)('a %s limit of %p ends %p', async (bound, limit, outcome) => {
    const turn = await play([reply('', [call('c1', 'a'), call('c2', 'a')]), reply('done')], {
      tools: [
        {
          name: 'a',
          readsOnly: true,
          irreversible: false,
          call: () => Promise.resolve(ok('12345')),
        },
      ],
      limits: { ...limits, [bound]: limit },
    });
    expect(turn.events.at(-1)).toEqual({ type: 'turn.ended', outcome });
  });

  test('a silent model ends the turn failed after the stall time', async () => {
    const turn = await play([], {
      model: () => new Promise(() => undefined),
      limits: { ...limits, stallMilliseconds: 20 },
    });
    expect(turn.events).toEqual([{ type: 'turn.ended', outcome: 'failed' }]);
  });

  test.each([
    ['toolCalls', { ...limits, toolCalls: 1 }],
    ['events', { ...limits, events: 1 }],
  ] as const)('a %s limit answers every call that did not run', async (_bound, bounded) => {
    const turn = await play([reply('', [call('c1', 'a'), call('c2', 'a')])], {
      tools: [
        {
          name: 'a',
          readsOnly: true,
          irreversible: false,
          call: () => Promise.resolve(ok('done')),
        },
      ],
      limits: bounded,
    });
    expect(turn.messages.filter((message) => message.role === 'tool')).toEqual([
      { role: 'tool', callId: 'c1', content: 'not run: limit reached', failed: true },
      { role: 'tool', callId: 'c2', content: 'not run: limit reached', failed: true },
    ]);
  });

  test('the proxy refusing at the cap ends the turn budget_stopped', async () => {
    const failure = runtimeFailure('error_runtime_budget_stopped', {
      runtime: 'edgar',
      operation: 'messages',
      retry: 'permanent',
      progress: 'refused',
      vendorCode: '402',
      cause: null,
    });
    const turn = await play([], { model: () => Promise.resolve(err(failure)) });
    expect(turn.events).toEqual([{ type: 'turn.ended', outcome: 'budget_stopped' }]);
  });

  test('reports no usage of its own; the proxy records it', async () => {
    const turn = await play([reply('', [call('c1', 'fs.read')]), reply('done')], {
      tools: [recording('fs.read', true, [])],
    });
    expect(turn.types.includes('usage')).toBe(false);
  });

  test('a model failure ends the turn failed', async () => {
    const failure = runtimeFailure('error_runtime_overloaded', {
      runtime: 'edgar',
      operation: 'messages',
      retry: 'temporary',
      progress: 'refused',
      vendorCode: '529',
      cause: null,
    });
    const turn = await play([], { model: () => Promise.resolve(err(failure)) });
    expect(turn.events).toEqual([{ type: 'turn.ended', outcome: 'failed' }]);
  });

  test('a cancel while a call runs leaves its outcome unknown', async () => {
    const controller = new AbortController();
    const hanging: ToolDescriptor = {
      name: 'shell',
      readsOnly: false,
      irreversible: true,
      call: () => {
        controller.abort();
        return new Promise(() => undefined);
      },
    };
    const turn = await play(
      [reply('', [call('c1', 'shell')])],
      { tools: [hanging] },
      controller.signal,
    );
    expect(turn.events.slice(-2)).toEqual([
      { type: 'tool.result', callId: 'c1', status: 'outcome_unknown', artifact: null },
      { type: 'turn.ended', outcome: 'cancelled' },
    ]);
  });
});

/**
 * Builds a session spec of our own runtime.
 * @param guardSocket The guard socket.
 * @returns The spec.
 */
function specFor(guardSocket: string): SessionSpec {
  return {
    sessionId: sessionId.parse(crypto.randomUUID()),
    runId: runId.parse(crypto.randomUUID()),
    stepId: stepId.parse(crypto.randomUUID()),
    parent: null,
    agent: {
      name: agentName.parse('assistant'),
      model: 'claude-sonnet-5-5',
      definitionSha256: '0'.repeat(64),
    },
    access: 'read-only',
    prefix,
    tools: [],
    policy: { version: 1, rules: [] },
    slot: null,
    guardSocket,
    budget: { sessionCapMicroUsd: null, runCapMicroUsd: null },
    resume: false,
    deadline: new Date(Date.now() + 60_000),
  };
}

test('our own runtime refuses to resume, as a crash loses its messages', async () => {
  const runtime = createdOn(
    edgarRuntime({
      model: () => Promise.resolve(ok(reply('hello'))),
      tools: () => [],
      limits,
      askTimeoutMilliseconds: 1_000,
    }),
    fakeHost,
  );
  expect([
    runtime.capabilities.resume,
    await runtime.start({ ...specFor('/missing.sock'), resume: true }, AbortSignal.timeout(1_000)),
  ]).toMatchObject([false, { ok: false, error: { code: 'error_runtime_resume_unsupported' } }]);
});

conformance('edgar', () => {
  const killed: SessionId[] = [];
  const adapter = edgarRuntime({
    model: () => Promise.resolve(ok(reply('hello'))),
    tools: (spec, signal) => {
      signal.addEventListener(
        'abort',
        () => {
          killed.push(spec.sessionId);
        },
        { once: true },
      );
      return [];
    },
    limits,
    askTimeoutMilliseconds: 1_000,
  });
  return {
    runtime: createdOn(adapter, fakeHost),
    spec: specFor,
    input: { message: 'hello', context: '' },
    killed: () => killed,
  };
});
