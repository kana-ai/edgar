import type { Problems } from '@edgar/core';

/** Where a command writes: normal output and problems. */
export interface Output {
  readonly print: (line: string) => void;
  readonly fail: (line: string) => void;
}

/** The process exit codes, by meaning. */
export const exitCodes = { ok: 0, failed: 1, usage: 2, interrupted: 130 } as const;

/** Writes output to stdout and problems to stderr. */
export const terminal: Output = {
  print: (line) => {
    console.log(line);
  },
  fail: (line) => {
    console.error(line);
  },
};

/**
 * Writes each problem and its fix.
 * @param problems The problems.
 * @param output Where to write.
 * @returns Nothing.
 */
export function printProblems(problems: Problems, output: Output): void {
  for (const problem of problems)
    output.fail(`${problem.message}\nfix: ${problem.fix}\ncode: ${problem.code}`);
}
