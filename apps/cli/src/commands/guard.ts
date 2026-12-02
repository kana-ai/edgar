import { blockingExit, hookOutput, hookRequest } from '@edgar/extension-claude-code';
import { askGuard } from '@edgar/runtime';
import { exitCodes, type Output } from './terminal';

/** What `edgar guard` needs: the session's guard socket, which shell tool the runtime's shell stands for, and the hook input. */
interface GuardInput {
  readonly socket: string;
  readonly shellTool: string;
  readonly hookInput: string;
}

/**
 * Runs the Claude Code `PreToolUse` hook: asks the session's guard and prints its decision; unreadable input blocks the call.
 * @param input The socket, the shell tool and the hook input text.
 * @param output Where to write.
 * @param ask Asks the guard; the socket client unless a test passes a fake.
 * @returns The exit code: 0 with a decision printed, or the blocking code.
 */
export async function guard(input: GuardInput, output: Output, ask = askGuard): Promise<number> {
  const request = hookRequest(input.hookInput, input.shellTool);
  if (request === undefined) {
    output.fail('edgar guard: the hook input is not a PreToolUse call; the call is blocked.');
    return blockingExit;
  }
  const answer = await ask(input.socket, request, 120_000);
  output.print(hookOutput(answer));
  return exitCodes.ok;
}
