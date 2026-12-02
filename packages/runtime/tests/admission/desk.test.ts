import { describe, expect, test } from 'bun:test';
import { err, ok, problem, type MountedTool, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import { openDesk, type DeskCall, type DeskLimits } from '../../src/admission/desk';
import { errors } from '../../src/error';
import { redactor } from '../../src/transcript/redact';
import { toolOf } from './tools';

const limits: DeskLimits = { calls: 3, milliseconds: 1_000, bytes: 65_536 };
const secret = 'workspace-secret-value';
/**
 * Opens a desk that holds one tool.
 * @param tool The tool.
 * @param changed The limits that differ.
 * @returns The desk and the calls it records.
 */
function deskOf(tool: MountedTool, changed: Partial<DeskLimits> = {}) {
  const calls: DeskCall[] = [];
  const desk = openDesk({
    tools: [tool],
    redact: redactor([secret]),
    record: (call) => {
      calls.push(call);
    },
    limits: { ...limits, ...changed },
  });
  return { desk, calls };
}

const signal = new AbortController().signal;

describe('the desk', () => {
  test('lists each tool it holds with the schema of its input', () => {
    const { desk } = deskOf(toolOf(async () => ok('never')));
    expect(desk.tools).toMatchObject([
      {
        name: 'vendor__look',
        description: 'Looks one thing up.',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      },
    ]);
  });

  test('runs a tool it holds and fences its answer', async () => {
    const { desk, calls } = deskOf(toolOf(async (q) => ok({ found: q })));
    const answer = await desk.run('vendor__look', { q: 'alpha' }, signal);
    expect(answer.ok).toBe(true);
    expect(answer.text).toMatch(/^<<<data-[0-9a-f]{32}\nData from vendor__look\./);
    expect(answer.text).toContain('{"found":"alpha"}');
    expect(calls).toMatchObject([{ tool: 'vendor__look', outcome: 'answered' }]);
    expect(JSON.stringify(calls)).not.toContain('alpha');
  });

  test('lists a field with a default as one the agent may leave out', () => {
    const tool = toolOf(async () => ok('never'));
    const { desk } = deskOf({ ...tool, input: z.strictObject({ q: z.string().default('all') }) });
    expect(desk.tools[0]?.inputSchema).not.toHaveProperty('required');
  });

  test('refuses a tool it does not hold', async () => {
    const { desk, calls } = deskOf(toolOf(async () => ok('never')));
    expect(await desk.run('vendor__write', {}, signal)).toMatchObject({ ok: false });
    expect(calls).toMatchObject([{ tool: 'vendor__write', outcome: 'refused' }]);
  });

  test('never runs a tool on input that does not parse', async () => {
    let ran = false;
    const { desk } = deskOf(
      toolOf(async () => {
        ran = true;
        return ok('ran');
      }),
    );
    expect(await desk.run('vendor__look', { q: 'a', extra: 1 }, signal)).toMatchObject({
      ok: false,
    });
    expect(ran).toBe(false);
  });

  test.each([
    ['a value', { q: `look for ${secret}` }],
    ['a key', { [secret]: 'x' }],
    ['a key shape', { q: `ghp_${'a'.repeat(36)}` }],
  ])('refuses input that holds a secret in %s', async (_where, input) => {
    let ran = false;
    const { desk, calls } = deskOf(
      toolOf(async () => {
        ran = true;
        return ok('ran');
      }),
    );
    const answer = await desk.run('vendor__look', input, signal);
    expect(answer.ok).toBe(false);
    expect(answer.text).not.toContain(secret);
    expect(ran).toBe(false);
    expect(calls).toMatchObject([{ outcome: 'refused' }]);
  });

  test('redacts and clips what a tool answers', async () => {
    const { desk } = deskOf(
      toolOf(async () => ok(`${secret} ${'x'.repeat(5_000)}`)),
      { bytes: 1_000 },
    );
    const { text } = await desk.run('vendor__look', { q: 'a' }, signal);
    expect(text).not.toContain(secret);
    expect(text).toContain('[redacted]');
    expect(text).toContain('[clipped');
    expect(text.length).toBeLessThan(1_500);
  });

  test("fences and redacts a tool's failure", async () => {
    const failing = toolOf(async () =>
      err(problem(errors, 'error_runtime_overloaded', { runtime: secret })),
    );
    const { desk, calls } = deskOf(failing);
    const answer = await desk.run('vendor__look', { q: 'a' }, signal);
    expect(answer.ok).toBe(false);
    expect(answer.text).toStartWith('<<<data-');
    expect(answer.text).toContain('[redacted]');
    expect(answer.text).not.toContain(secret);
    expect(calls).toMatchObject([{ outcome: 'failed' }]);
  });

  test('answers an error when a tool throws, and goes on', async () => {
    const { desk, calls } = deskOf(
      toolOf(async (q) => {
        if (q === 'bug') throw new Error('broken');
        return ok('fine');
      }),
    );
    expect(await desk.run('vendor__look', { q: 'bug' }, signal)).toMatchObject({ ok: false });
    expect(await desk.run('vendor__look', { q: 'a' }, signal)).toMatchObject({ ok: true });
    expect(calls).toMatchObject([
      { outcome: 'crashed', reason: 'broken' },
      { outcome: 'answered' },
    ]);
  });

  test('answers an error for a value that is not JSON', async () => {
    const { desk, calls } = deskOf(toolOf(async () => ok(1n)));
    expect(await desk.run('vendor__look', { q: 'a' }, signal)).toMatchObject({ ok: false });
    expect(calls).toMatchObject([{ outcome: 'crashed' }]);
  });

  test('stops waiting for a tool that ignores its signal, and aborts it', async () => {
    let seen: AbortSignal | undefined;
    const { desk, calls } = deskOf(
      toolOf((_q, call) => {
        seen = call.signal;
        return Promise.withResolvers<Result<unknown, Problem>>().promise;
      }),
      { milliseconds: 20 },
    );
    expect(await desk.run('vendor__look', { q: 'a' }, signal)).toMatchObject({ ok: false });
    expect(seen?.aborted).toBe(true);
    expect(calls).toMatchObject([{ outcome: 'timed_out' }]);
  });

  test('runs only as many calls as a session may make', async () => {
    const { desk, calls } = deskOf(
      toolOf(async () => ok('fine')),
      { calls: 2 },
    );
    const answers = await Promise.all(
      ['a', 'b', 'c'].map(async (q) => desk.run('vendor__look', { q }, signal)),
    );
    expect(answers.map((answer) => answer.ok)).toEqual([true, true, false]);
    expect(calls.map((call) => call.outcome).toSorted()).toEqual([
      'answered',
      'answered',
      'refused',
    ]);
  });
});
