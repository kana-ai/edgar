import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';

/** A plain file name: no folder, no leading dot. */
export const PlainFileName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'use a plain file name');

/** The most bytes one file an extension hands over may hold. */
export const fileBytes = 5 * 1024 * 1024;

/** The most characters one program file may hold. */
const sourceLimit = 1_000_000;

/** One argument of a program's command line. */
const Argument = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\0'), { error: 'use no NUL character' });

/** A program an extension runs in the sandbox: its name, the clean copy it runs in, whether it reaches the package registries or no network at all, its files with the one that is run, the interpreter that runs it, its arguments, and how many seconds it may take. */
export const SandboxProgram = z
  .strictObject({
    name: PlainFileName,
    copy: z.enum(['base', 'change']),
    network: z.enum(['none', 'registries']),
    interpreter: z.array(Argument).min(1).max(8),
    main: PlainFileName,
    files: z
      .array(z.strictObject({ name: PlainFileName, contents: z.string().max(sourceLimit) }))
      .min(1)
      .max(20)
      .refine((files) => new Set(files.map((file) => file.name)).size === files.length, {
        error: 'use each file name once',
      }),
    arguments: z.array(Argument).max(64),
    timeoutSeconds: z.int().min(1).max(3600),
  })
  .refine((program) => program.files.some((file) => file.name === program.main), {
    error: 'name one of the files',
    path: ['main'],
  });
/** A program an extension runs in the sandbox. */
export type SandboxProgram = z.infer<typeof SandboxProgram>;

/** How a program ended: its exit code, null when it was stopped, whether it was stopped or ran out of time, the redacted end of its output when it failed, and the files it left in the folder named by EDGAR_OUTPUT. */
export interface SandboxAnswer {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly output: string;
  readonly files: readonly { readonly name: string; readonly contents: Uint8Array }[];
}

/** Runs an extension's programs apart from the run's own checkout: on a clean copy of the base commit, or of the base with the whole change, as a user with no access to anything else. */
export interface Sandbox {
  /** Runs one program; a copy is made and set up at its first program and kept for the next ones. A program stopped by the signal still answers with the files it left. */
  readonly run: (
    program: SandboxProgram,
    signal: AbortSignal,
  ) => Promise<Result<SandboxAnswer, ProviderError>>;
}
