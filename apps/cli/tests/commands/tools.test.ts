import { describe, expect, test } from 'bun:test';
import { err, ok } from '@edgar/core';
import type { GuardRequest, ToolAnswer } from '@edgar/runtime';
import { tools, type ToolHost } from '../../src/commands/tools';

const listed = [{ name: 'vendor__look', description: 'Looks one thing up.', inputSchema: {} }];

/**
 * Plays messages to the command and collects what it answers.
 * @param messages The messages, written as JSON unless they are text.
 * @param changed What the host answers instead.
 * @returns The exit code, the answers by id, every line printed and the calls the host was asked for.
 */
async function played(messages: readonly unknown[], changed: Partial<ToolHost> = {}) {
  const answers = new Map<unknown, unknown>();
  const printed: string[] = [];
  const asked: GuardRequest[] = [];
  const host: ToolHost = {
    list: async () => ok(listed),
    call: async (_socket, request): Promise<ToolAnswer> => {
      asked.push(request);
      return { ok: true, text: 'found' };
    },
    ...changed,
  };
  const lines = (async function* () {
    for (const message of messages)
      yield typeof message === 'string' ? message : JSON.stringify(message);
  })();
  const output = {
    print: (line: string) => {
      printed.push(line);
      const answer: unknown = JSON.parse(line);
      if (typeof answer === 'object' && answer !== null && 'id' in answer)
        answers.set(answer.id, answer);
    },
    fail: () => undefined,
  };
  const code = await tools({ socket: '/run/guard.sock', lines }, output, host);
  return { code, answers, printed, asked };
}

const call = (id: number, name = 'vendor__look') => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: { q: 'alpha' } },
});

describe('edgar tools', () => {
  test('introduces itself in the version asked for, and in its newest for one it does not know', async () => {
    const hello = (id: number, protocolVersion: string) => ({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: { protocolVersion, capabilities: {}, clientInfo: { name: 'x', version: '1' } },
    });
    const { answers, code, printed } = await played([
      hello(1, '2025-03-26'),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      hello(2, '1999-01-01'),
    ]);
    expect(answers.get(1)).toMatchObject({ result: { protocolVersion: '2025-03-26' } });
    expect(answers.get(2)).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
    expect(printed).toHaveLength(2);
    expect(code).toBe(0);
  });

  test("lists the session's tools", async () => {
    const { answers } = await played([{ jsonrpc: '2.0', id: 'a', method: 'tools/list' }]);
    expect(answers.get('a')).toMatchObject({ result: { tools: listed } });
  });

  test('answers an error when the list cannot be read', async () => {
    const list = async () => err('the guard is unreachable');
    const { answers } = await played([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { list });
    expect(answers.get(1)).toMatchObject({ error: { message: 'the guard is unreachable' } });
  });

  test('asks the host to run each call, under a call id of its own', async () => {
    const { answers, asked } = await played([call(1), call(2)]);
    expect(answers.get(1)).toMatchObject({
      result: { content: [{ type: 'text', text: 'found' }], isError: false },
    });
    expect(asked.map(({ tool, input }) => ({ tool, input }))).toEqual([
      { tool: 'vendor__look', input: { q: 'alpha' } },
      { tool: 'vendor__look', input: { q: 'alpha' } },
    ]);
    expect(new Set(asked.map((request) => request.callId)).size).toBe(2);
  });

  test('marks a call the host did not run as an error the agent reads', async () => {
    const refusal = { ok: false, text: 'denied: not held' };
    const { answers } = await played([call(1)], { call: async () => refusal });
    expect(answers.get(1)).toMatchObject({
      result: { content: [{ type: 'text', text: 'denied: not held' }], isError: true },
    });
  });

  test('answers a later message while a call runs, and the call before it ends', async () => {
    const release = Promise.withResolvers<ToolAnswer>();
    const seen: string[] = [];
    const lines = (async function* () {
      yield JSON.stringify(call(1));
      yield JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
      await Bun.sleep(1);
      release.resolve({ ok: true, text: 'late' });
    })();
    const output = { print: (line: string) => seen.push(line), fail: () => undefined };
    const host = { list: async () => ok(listed), call: () => release.promise };
    await tools({ socket: '/run/guard.sock', lines }, output, host);
    expect(seen.map((line) => line.includes('late'))).toEqual([false, true]);
  });

  test('refuses what it cannot read or does not know, and goes on', async () => {
    const { answers, asked } = await played([
      'not json',
      { jsonrpc: '2.0', id: 3, method: 'resources/list' },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 7 } },
      { jsonrpc: '2.0', id: 5, method: 'ping' },
    ]);
    expect(answers.get(null)).toMatchObject({ error: { code: -32700 } });
    expect(answers.get(3)).toMatchObject({ error: { code: -32601 } });
    expect(answers.get(4)).toMatchObject({ error: { code: -32602 } });
    expect(answers.get(5)).toMatchObject({ result: {} });
    expect(asked).toEqual([]);
  });
});
