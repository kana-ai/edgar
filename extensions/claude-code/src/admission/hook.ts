import { fromThrowing } from '@edgar/core';
import type { GuardAnswer, GuardRequest } from '@edgar/runtime';
import { z } from 'zod';
import { guardToolOf } from './tools';

/** The exit code that makes Claude Code block the tool call. */
export const blockingExit = 2;

/** The part of Claude Code's `PreToolUse` hook input the guard reads. */
const PreToolUse = z.object({
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
  tool_use_id: z.string().regex(/^[!-~]{1,200}$/),
});

/**
 * Reads the input of Claude Code's `PreToolUse` hook as a guard request.
 * @param text The hook input.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns The guard request, or undefined when the input is not a PreToolUse call.
 */
export function hookRequest(text: string, shellTool: string): GuardRequest | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const hook = PreToolUse.safeParse(json.ok ? json.value : undefined);
  if (!hook.success) return undefined;
  const { tool_use_id: callId, tool_name: name, tool_input: input } = hook.data;
  return { callId, tool: guardToolOf(name, shellTool), input };
}

/**
 * Maps the guard's answer to Claude Code's hook output.
 * @param answer The guard's answer.
 * @returns The JSON Claude Code reads.
 */
export function hookOutput(answer: GuardAnswer): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: answer.decision,
      permissionDecisionReason: answer.reason,
    },
  });
}
