import { describe, expect, test } from 'bun:test';
import { hookOutput, hookRequest } from '../../src/admission/hook';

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

describe('hookRequest', () => {
  test.each([
    ['Bash', 'shell.readonly'],
    ['Read', 'fs.read'],
    ['Grep', 'fs.search'],
    ['Write', 'fs.edit'],
    ['WebFetch', 'claude:WebFetch'],
    ['mcp__edgar__vendor__look', 'vendor__look'],
    ['mcp__edgar__shell', 'claude:mcp__edgar__shell'],
    ['mcp__edgar__fs.edit', 'claude:mcp__edgar__fs.edit'],
    ['mcp__other__vendor__look', 'claude:mcp__other__vendor__look'],
  ])('maps the Claude tool %s to %s', (name, tool) => {
    expect(hookRequest(JSON.stringify({ ...bash, tool_name: name }), 'shell.readonly')).toEqual({
      callId: 'toolu_01',
      tool,
      input: bash.tool_input,
    });
  });

  test.each(['not json', '{}', JSON.stringify({ ...bash, hook_event_name: 'PostToolUse' })])(
    'reads no request from %s',
    (text) => {
      expect(hookRequest(text, 'shell')).toBeUndefined();
    },
  );
});

describe('hookOutput', () => {
  test.each(['allow', 'deny'] as const)('maps a guard %s back to the hook output', (decision) => {
    const text = hookOutput({ decision, clearedBy: 'policy', reason: 'policy' });
    expect(JSON.parse(text)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: 'policy',
      },
    });
  });
});
