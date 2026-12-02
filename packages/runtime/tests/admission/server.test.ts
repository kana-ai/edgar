import { afterAll, describe, expect, test } from 'bun:test';
import { ok, type MountedTool, type Problem, type Result } from '@edgar/core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callTool, listTools } from '../../src/admission/client';
import { deskLimits, openDesk, type DeskCall } from '../../src/admission/desk';
import type { GuardOptions } from '../../src/admission/guard';
import { ToolAnswer } from '../../src/admission/protocol';
import { startGuard } from '../../src/admission/server';
import { redactor } from '../../src/transcript/redact';
import { toolOf } from './tools';

const disposers: AsyncDisposable[] = [];

afterAll(async () => {
  for (const disposer of disposers) await disposer[Symbol.asyncDispose]();
});

/**
 * Starts a guard with a desk on a fresh socket.
 * @param tool The desk's one tool, or undefined for a guard without a desk.
 * @param options The tool the policy allows, and the bytes one call may answer.
 * @returns The guard's socket, the guard and the recorded calls.
 */
function served(
  tool: MountedTool | undefined,
  { allowed = 'vendor__look', bytes = deskLimits.bytes } = {},
) {
  const calls: DeskCall[] = [];
  const record = (call: DeskCall): void => {
    calls.push(call);
  };
  const decided: string[] = [];
  const options: GuardOptions = {
    socket: join(tmpdir(), `eg-${crypto.randomUUID().slice(0, 8)}.sock`),
    policy: { version: 1, rules: [{ effect: 'allow', tool: allowed }] },
    ask: async () => ({ decision: 'deny', clearedBy: 'reviewer' }),
    record: (event) => {
      decided.push(event.decision);
    },
    askTimeoutMilliseconds: 1_000,
    ...(tool === undefined
      ? {}
      : {
          desk: openDesk({
            tools: [tool],
            redact: redactor([]),
            admits: (key) => key === 'the-key',
            record,
            limits: { ...deskLimits, bytes },
          }),
        }),
  };
  const started = startGuard(options);
  if (!started.ok) throw new Error(started.error);
  disposers.push(started.value);
  return { socket: options.socket, guard: started.value, calls, decided };
}

const request = { key: 'the-key', callId: 'c1', tool: 'vendor__look', input: { q: 'alpha' } };

describe('a tool call on the guard socket', () => {
  test('answers what the desk answers', async () => {
    const { socket, decided } = served(toolOf(async (q) => ok(q)));
    const answer = await callTool(socket, request, 2_000);
    expect(answer.ok).toBe(true);
    expect(answer.text).toContain('alpha');
    expect(decided).toEqual(['allow']);
  });

  test('reads an input whose characters arrive in two parts', async () => {
    const { socket } = served(toolOf(async (q) => ok(q)));
    const line = new TextEncoder().encode(
      `${JSON.stringify({ run: true, ...request, input: { q: 'é' } })}\n`,
    );
    const half = line.indexOf(0xc3) + 1;
    const answered = Promise.withResolvers<string>();
    const client = await Bun.connect({
      unix: socket,
      socket: { data: (_open, chunk) => answered.resolve(chunk.toString()) },
    });
    client.write(line.subarray(0, half));
    await Bun.sleep(20);
    client.write(line.subarray(half));
    const { text } = ToolAnswer.parse(JSON.parse(await answered.promise));
    expect(text).toContain('\né\n');
  });

  test('is denied by the policy without reaching the desk', async () => {
    const { socket, calls, decided } = served(
      toolOf(async (q) => ok(q)),
      { allowed: 'fs.read' },
    );
    expect(await callTool(socket, request, 2_000)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    expect(decided).toEqual(['deny']);
  });

  test('is refused when the session has no desk', async () => {
    const { socket } = served(undefined);
    expect(await callTool(socket, request, 2_000)).toMatchObject({ ok: false });
  });

  test('carries an answer far larger than one socket write, whole', async () => {
    const text = 'é€\u0001'.repeat(300_000);
    const { socket } = served(
      toolOf(async () => ok(text)),
      { bytes: 2_000_000 },
    );
    const answer = await callTool(socket, request, 5_000);
    expect(answer.text.includes(text)).toBe(true);
  });

  test('aborts a running call when its caller goes away', async () => {
    const aborted = Promise.withResolvers<boolean>();
    const { socket } = served(
      toolOf((_q, call) => {
        call.signal.addEventListener('abort', () => aborted.resolve(true));
        return Promise.withResolvers<Result<unknown, Problem>>().promise;
      }),
    );
    expect(await callTool(socket, request, 50)).toMatchObject({ ok: false });
    expect(await aborted.promise).toBe(true);
  });

  test('aborts a running call when the guard is disposed', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const { socket, guard } = served(
      toolOf((_q, call) => {
        started.resolve(call.signal);
        return Promise.withResolvers<Result<unknown, Problem>>().promise;
      }),
    );
    const answer = callTool(socket, request, 2_000);
    const running = await started.promise;
    await guard[Symbol.asyncDispose]();
    expect(await answer).toMatchObject({ ok: false });
    expect(running.aborted).toBe(true);
  });

  test.each([['{"run":true}\n'], ['{"run":true,"callId":"c1","tool":"vendor__look"}\n']])(
    'denies the malformed line %s without running anything',
    async (line) => {
      const { socket, calls } = served(toolOf(async (q) => ok(q)));
      const answered = Promise.withResolvers<string>();
      await Bun.connect({
        unix: socket,
        socket: {
          open: (open) => {
            open.write(line);
          },
          data: (_open, chunk) => answered.resolve(chunk.toString()),
        },
      });
      expect(JSON.parse(await answered.promise)).toMatchObject({ decision: 'deny' });
      expect(calls).toEqual([]);
    },
  );
});

describe('the tool list', () => {
  test('names the tools the session holds', async () => {
    const { socket } = served(toolOf(async () => ok('never')));
    const listed = await listTools(socket, 'the-key', 1_000);
    expect(listed.ok && listed.value.map((tool) => tool.name)).toEqual(['vendor__look']);
  });

  test('is empty for a session that holds none', async () => {
    const { socket } = served(undefined);
    expect(await listTools(socket, 'the-key', 1_000)).toEqual({ ok: true, value: [] });
  });

  test('says why none came', async () => {
    const { socket, guard } = served(undefined);
    await guard[Symbol.asyncDispose]();
    expect(await listTools(socket, 'the-key', 1_000)).toMatchObject({ ok: false });
  });

  test('is empty for a caller without the key of the session', async () => {
    const { socket } = served(toolOf(async () => ok('never')));
    expect(await listTools(socket, 'another-key', 1_000)).toEqual({ ok: true, value: [] });
  });
});

test('a tool call under the longest name a mounted tool may have is answered', async () => {
  const tool = `${'m'.repeat(63)}__${'t'.repeat(48)}`;
  const { socket } = served({ ...toolOf(async () => ok('found')), name: tool }, { allowed: tool });
  expect(await callTool(socket, { ...request, tool }, 1_000)).toMatchObject({ ok: true });
});

describe('a caller without the key of the session', () => {
  test('has no call judged, counted or run', async () => {
    let ran = false;
    const { socket, calls, decided } = served(
      toolOf(async () => {
        ran = true;
        return ok('found');
      }),
    );
    expect(await callTool(socket, { ...request, key: 'another-key' }, 1_000)).toMatchObject({
      ok: false,
    });
    expect({ ran, calls, decided }).toEqual({ ran: false, calls: [], decided: [] });
  });
});
