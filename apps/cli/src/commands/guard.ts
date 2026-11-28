import { fromThrowing } from '@edgar/core';
import { askGuard, guardToolOf, type GuardAnswer, type GuardRequest } from '@edgar/runtime';
import { z } from 'zod';
import { exitCodes, type Output } from './terminal';

/** The exit code that makes Claude Code block the tool call. */
export const blockingExit = 2;

/** The part of Claude Code's `PreToolUse` hook input the guard reads. */
export const PreToolUse = z.object({
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
  tool_use_id: z.string().regex(/^[!-~]{1,200}$/),
});
/** Claude Code's `PreToolUse` hook input. */
export type PreToolUse = z.infer<typeof PreToolUse>;

/** What `edgar guard` needs: the session's guard socket, which shell tool Bash stands for, and the hook input. */
export interface GuardInput {
  readonly socket: string;
  readonly shellTool: string;
  readonly hookInput: string;
}

/**
 * Maps a Claude Code tool call to a guard request.
 * @param hook The hook input.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns The guard request.
 */
export function guardRequestOf(hook: PreToolUse, shellTool: string): GuardRequest {
  return {
    callId: hook.tool_use_id,
    tool: guardToolOf(hook.tool_name, shellTool),
    input: hook.tool_input,
  };
}

/**
 * Maps the guard's answer to Claude Code's hook output.
 * @param answer The guard's answer.
 * @returns The JSON Claude Code reads.
 */
export function hookOutputOf(answer: GuardAnswer): unknown {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: answer.decision,
      permissionDecisionReason: answer.reason,
    },
  };
}

/**
 * Runs the Claude Code `PreToolUse` hook: asks the session's guard and prints its decision; unreadable input blocks the call.
 * @param input The socket, the shell tool and the hook input text.
 * @param output Where to write.
 * @param ask Asks the guard; the socket client unless a test passes a fake.
 * @returns The exit code: 0 with a decision printed, or the blocking code.
 */
export async function guard(input: GuardInput, output: Output, ask = askGuard): Promise<number> {
  const json = fromThrowing(
    (): unknown => JSON.parse(input.hookInput),
    () => undefined,
  );
  const hook = PreToolUse.safeParse(json.ok ? json.value : undefined);
  if (!hook.success) {
    output.fail('edgar guard: the hook input is not a PreToolUse call; the call is blocked.');
    return blockingExit;
  }
  const answer = await ask(input.socket, guardRequestOf(hook.data, input.shellTool), 120_000);
  output.print(JSON.stringify(hookOutputOf(answer)));
  return exitCodes.ok;
}
