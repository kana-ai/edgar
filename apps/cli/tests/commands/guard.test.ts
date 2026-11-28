import { describe, expect, test } from 'bun:test';
import type { GuardAnswer, GuardRequest } from '@edgar/runtime';
import {
  blockingExit,
  guard,
  guardRequestOf,
  hookOutputOf,
  PreToolUse,
} from '../../src/commands/guard';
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
  test.each([
    ['Bash', 'shell.readonly'],
    ['Read', 'fs.read'],
    ['Grep', 'fs.search'],
    ['Write', 'fs.edit'],
    ['WebFetch', 'claude:WebFetch'],
  ])('maps the Claude tool %s to %s', (name, tool) => {
    const hook = PreToolUse.parse({ ...bash, tool_name: name });
    expect(guardRequestOf(hook, 'shell.readonly')).toEqual({
      callId: 'toolu_01',
      tool,
      input: bash.tool_input,
    });
  });

  test.each(['allow', 'deny'] as const)('maps a guard %s back to the hook output', (decision) => {
    expect(hookOutputOf({ decision, clearedBy: 'policy', reason: 'policy' })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: 'policy',
      },
    });
  });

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
      ).toBe(blockingExit);
      expect(lines.printed).toEqual([]);
    },
  );
});
