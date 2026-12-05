import type { CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { editsCheckout, guardToolOf, refusedEdit } from '@edgar/extension-claude-code';
import { askGuard, type GuardAnswer } from '@edgar/runtime';

/** Where the SDK's callbacks send each tool call, and the session's checkout. */
export interface GuardTarget {
  readonly socket: string;
  readonly shellTool: string;
  readonly timeoutMilliseconds: number;
  readonly checkout: string | null;
}

/**
 * Asks the session's guard about one SDK tool call; a call with no usable id gets a fresh one.
 * @param target The guard.
 * @param tool The Claude tool name.
 * @param input The tool input.
 * @param toolUseId The SDK's tool use id.
 * @returns The guard's answer; any failure is a deny.
 */
function ask(
  target: GuardTarget,
  tool: string,
  input: Record<string, unknown>,
  toolUseId: string | undefined,
): Promise<GuardAnswer> {
  const callId =
    toolUseId !== undefined && /^[!-~]{1,200}$/.test(toolUseId) ? toolUseId : crypto.randomUUID();
  return askGuard(
    target.socket,
    { callId, tool: guardToolOf(tool, target.shellTool), input },
    target.timeoutMilliseconds,
  );
}

/**
 * Builds the SDK's permission callback: every permission request goes to the guard; an edit Claude Code still asks about, the PreToolUse hook having allowed it, is of a file Claude Code protects, so it goes on to the guard only inside the checkout, outside .git.
 * @param target The guard.
 * @returns The callback.
 */
export function guardPermission(target: GuardTarget): CanUseTool {
  return async (tool, input, options) => {
    const edit = guardToolOf(tool, target.shellTool) === 'fs.edit';
    if (edit && (target.checkout === null || !editsCheckout(target.checkout, tool, input)))
      return { behavior: 'deny', message: refusedEdit };
    const answer = await ask(target, tool, input, options.toolUseID);
    return answer.decision === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: answer.reason };
  };
}

/**
 * Builds the SDK's PreToolUse hook: every tool call goes to the guard before it runs.
 * @param target The guard.
 * @returns The hook.
 */
export function guardHook(target: GuardTarget): HookCallback {
  return async (input, toolUseId) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const tool = input.tool_name;
    const toolInput =
      typeof input.tool_input === 'object' && input.tool_input !== null
        ? Object.fromEntries(Object.entries(input.tool_input))
        : {};
    const answer = await ask(target, tool, toolInput, toolUseId);
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: answer.decision,
        permissionDecisionReason: answer.reason,
      },
    };
  };
}
