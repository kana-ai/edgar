import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { errors } from '../error';
import type { Step } from '../plan/layout';

/**
 * Runs one command with its output on the terminal.
 * @param step The command, its folder and extra variables.
 * @returns Nothing, or `error_release_command_failed` with the exit code.
 */
export async function runStep(step: Step): Promise<Result<void, Problem>> {
  const command = step.argv.join(' ');
  const exited = await fromPromise(
    () =>
      Bun.spawn([...step.argv], {
        cwd: step.cwd,
        env: { ...process.env, ...step.environment },
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      }).exited,
    (thrown) =>
      problem(errors, 'error_release_command_failed', { command, code: describeThrown(thrown) }),
  );
  if (!exited.ok) return exited;
  return exited.value === 0
    ? ok(undefined)
    : err(problem(errors, 'error_release_command_failed', { command, code: exited.value }));
}

/**
 * Runs one command and reads what it prints.
 * @param argv The command.
 * @param cwd Its folder.
 * @returns Its output, or `error_release_command_failed`.
 */
export async function readCommand(
  argv: readonly string[],
  cwd: string,
): Promise<Result<string, Problem>> {
  const command = argv.join(' ');
  const failed = (code: string | number): Problem =>
    problem(errors, 'error_release_command_failed', { command, code });
  const run = await fromPromise(
    async () => {
      const child = Bun.spawn([...argv], {
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'inherit',
      });
      const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      return { text, code };
    },
    (thrown) => failed(describeThrown(thrown)),
  );
  if (!run.ok) return run;
  return run.value.code === 0 ? ok(run.value.text) : err(failed(run.value.code));
}
