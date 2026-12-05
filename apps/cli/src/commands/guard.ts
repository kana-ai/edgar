import {
  blockingExit,
  hookOutput,
  hookRequest,
  permissionOutput,
} from '@edgar/extension-claude-code';
import { askGuard } from '@edgar/runtime';
import { exitCodes, type Output } from './terminal';

/** What `edgar guard` needs: the session's guard socket, which shell tool the runtime's shell stands for, the hook input, and, for a `PermissionRequest` hook, the session's checkout. */
interface GuardInput {
  readonly socket: string;
  readonly shellTool: string;
  readonly hookInput: string;
  readonly checkout?: string | undefined;
}

/**
 * Answers a `PermissionRequest` hook.
 * @param hookInput The hook input text.
 * @param checkout The session's checkout.
 * @param output Where to write.
 * @returns The exit code: 0 with a decision printed, or the blocking code.
 */
function permit(hookInput: string, checkout: string, output: Output): number {
  const decision = permissionOutput(hookInput, checkout);
  if (decision === undefined) {
    output.fail('edgar guard: the hook input is not a PermissionRequest; the call is blocked.');
    return blockingExit;
  }
  output.print(decision);
  return exitCodes.ok;
}

/**
 * Runs a Claude Code hook: for `PreToolUse`, asks the session's guard and prints its decision; with a checkout, for `PermissionRequest`, prints the answer to Claude Code's second question, the guard having allowed the call already: an edit only inside the checkout outside .git, any other call; unreadable input blocks the call.
 * @param input The socket, the shell tool and the hook input text.
 * @param output Where to write.
 * @param ask Asks the guard; the socket client unless a test passes a fake.
 * @returns The exit code: 0 with a decision printed, or the blocking code.
 */
export async function guard(input: GuardInput, output: Output, ask = askGuard): Promise<number> {
  if (input.checkout !== undefined) return permit(input.hookInput, input.checkout, output);
  const request = hookRequest(input.hookInput, input.shellTool);
  if (request === undefined) {
    output.fail('edgar guard: the hook input is not a PreToolUse call; the call is blocked.');
    return blockingExit;
  }
  const answer = await ask(input.socket, request, 120_000);
  output.print(hookOutput(answer));
  return exitCodes.ok;
}
