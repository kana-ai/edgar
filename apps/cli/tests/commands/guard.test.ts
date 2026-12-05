import { describe, expect, test } from 'bun:test';
import type { GuardAnswer, GuardRequest } from '@edgar/runtime';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guard } from '../../src/commands/guard';
import type { Output } from '../../src/commands/terminal';

/**
 * Collects what a command writes.
 * @returns The output and the lines written to each stream.
 */
function capture(): {
  readonly output: Output;
  readonly printed: string[];
  readonly failed: string[];
} {
  const printed: string[] = [];
  const failed: string[] = [];
  return {
    output: {
      print: (line) => {
        printed.push(line);
      },
      fail: (line) => {
        failed.push(line);
      },
    },
    printed,
    failed,
  };
}

const bash = {
  session_id: 's',
  transcript_path: '/tmp/t.jsonl',
  cwd: '/srv/slots/run-1',
  permission_mode: 'default',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'git status', description: 'Show status' },
  tool_use_id: 'toolu_01',
};

describe('edgar guard', () => {
  test('asks the guard on the given socket and prints its decision', async () => {
    const asked: [string, GuardRequest][] = [];
    const ask = (socket: string, request: GuardRequest): Promise<GuardAnswer> => {
      asked.push([socket, request]);
      return Promise.resolve({ decision: 'deny', clearedBy: 'person', reason: 'no' });
    };
    const lines = capture();
    const code = await guard(
      { socket: '/run/g.sock', shellTool: 'shell', hookInput: JSON.stringify(bash) },
      lines.output,
      ask,
    );
    expect(code).toBe(0);
    expect(asked).toEqual([
      ['/run/g.sock', { callId: 'toolu_01', tool: 'shell', input: bash.tool_input }],
    ]);
    expect(lines.printed.map((line): unknown => JSON.parse(line))).toEqual([
      {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'no',
        },
      },
    ]);
  });

  test.each(['not json', '{}', JSON.stringify({ ...bash, hook_event_name: 'PostToolUse' })])(
    'blocks the call when the hook input is unreadable: %s',
    async (hookInput) => {
      const lines = capture();
      expect(
        await guard({ socket: '/run/g.sock', shellTool: 'shell', hookInput }, lines.output),
      ).toBe(2);
      expect(lines.printed).toEqual([]);
    },
  );

  test.each([
    ['.claude/skills/review/SKILL.md', 'allow'],
    ['.yarn/patches/tool-npm-1.0.0.patch', 'allow'],
    ['.git/config', 'deny'],
    ['.claude/settings.json', 'deny'],
  ])('answers a permission request for %s without asking the guard', async (path, behavior) => {
    const checkout = await mkdtemp(join(tmpdir(), 'checkout-'));
    await using stack = new AsyncDisposableStack();
    stack.defer(() => rm(checkout, { recursive: true }));
    const hookInput = JSON.stringify({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Edit',
      tool_input: { file_path: join(checkout, path) },
    });
    const lines = capture();
    const asked: string[] = [];
    const code = await guard(
      { socket: '/run/g.sock', shellTool: 'shell', hookInput, checkout },
      lines.output,
      (socket): Promise<GuardAnswer> => {
        asked.push(socket);
        return Promise.resolve({ decision: 'allow', clearedBy: 'policy', reason: '' });
      },
    );
    expect([code, asked]).toEqual([0, []]);
    expect(lines.printed.map((line): unknown => JSON.parse(line))).toMatchObject([
      { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior } } },
    ]);
  });

  test('allows a shell command Claude Code wants approved, which the guard already allowed', async () => {
    const hookInput = JSON.stringify({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'cp new.patch .yarn/patches/tool.patch && yarn install' },
    });
    const lines = capture();
    const code = await guard(
      { socket: '/run/g.sock', shellTool: 'shell', hookInput, checkout: '/slot' },
      lines.output,
    );
    expect(code).toBe(0);
    expect(lines.printed.map((line): unknown => JSON.parse(line))).toEqual([
      {
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      },
    ]);
  });

  test('blocks a permission request it cannot read', async () => {
    const lines = capture();
    const input = { socket: '/run/g.sock', shellTool: 'shell', checkout: '/slot' };
    expect(await guard({ ...input, hookInput: JSON.stringify(bash) }, lines.output)).toBe(2);
    expect(lines.printed).toEqual([]);
  });
});
