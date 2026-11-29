import {
  err,
  ok,
  problem,
  type Problem,
  type Progress,
  type ProviderError,
  type Result,
  type Retry,
} from '@edgar/core';
import { join } from 'node:path';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';
import type { HostEffects } from '../sessions/host';

/** The root-owned helper that runs a run's dev stack with docker compose; edgard reaches it through sudo and names only a verb, a project, a slot and a run, never a path or a flag. */
export const stackHelper = '/usr/local/sbin/edgar-stack-run';

/** The verbs the stack helper runs, the same list as its own; a new verb joins both. */
export const stackVerbs = ['up', 'health', 'down'] as const;

/** One verb of the stack helper. */
export type StackVerb = (typeof stackVerbs)[number];

/** The exit code the helper's health answers with while the stack is still turning healthy. */
export const notHealthyYet = 75;

/** The exit code the helper's up answers with when it took the stack down again because a port was published beyond loopback. */
export const portsPublic = 65;

/** A run's stack: its project, the slot of the project's pool it leased, and the run. */
export interface StackTarget {
  readonly project: string;
  readonly slot: number;
  readonly run: string;
}

/** What a call to the helper needs: the host's write and capture, and the session root, where edgard writes the environment file the helper reads. */
export interface HelperContext {
  readonly effects: Pick<HostEffects, 'write' | 'capture'>;
  readonly sessionRoot: string;
}

/** How the helper's call ended: its exit code and the end of its output. */
export interface HelperExit {
  readonly code: number;
  readonly output: string;
}

/**
 * Names a stack's failure as the outside call it is.
 * @param found The problem.
 * @param operation The verb or step that failed.
 * @param retry Whether trying again can help.
 * @param progress How far the call got.
 * @returns The provider error.
 */
export function stackFailure(
  found: Problem,
  operation: string,
  retry: Retry,
  progress: Progress,
): ProviderError {
  return {
    ...found,
    retry,
    progress,
    provider: 'stack',
    operation,
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the sudo call of one helper verb, after checking each value the way the helper checks it again.
 * @param verb The verb.
 * @param target The project, slot and run.
 * @returns The argv, or `error_stack_call_invalid` naming the value it refuses.
 */
export function helperArguments(
  verb: StackVerb,
  target: StackTarget,
): Result<readonly string[], Problem> {
  const refused = (field: string, reason: string) =>
    err(problem(errors, 'error_stack_call_invalid', { field, reason }));
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(target.project))
    return refused('the project', 'it is not a project name');
  if (!Number.isInteger(target.slot) || target.slot < 1 || target.slot > 999)
    return refused('the slot', 'it is not a whole number from 1 to 999');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(target.run))
    return refused('the run', 'it is not a lowercase uuid');
  return ok(['sudo', '-n', stackHelper, verb, target.project, String(target.slot), target.run]);
}

/**
 * Writes a stack's variables as the helper reads them: one `NAME='value'` line each, sorted, single-quoted so compose takes the value as written.
 * @param variables The stack's variables.
 * @returns The file's text.
 */
export function environmentText(variables: RunVariables): string {
  return Object.entries(variables)
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, value]) => `${name}='${value}'\n`)
    .join('');
}

/**
 * Calls one helper verb on a run's stack: writes the stack's variables where the helper reads them, at mode 600, then runs the helper through sudo.
 * @param context The host's effects and the session root.
 * @param verb The verb.
 * @param target The project, slot and run.
 * @param variables The stack's variables.
 * @returns How the helper exited, or why it could not be called.
 */
export async function callHelper(
  context: HelperContext,
  verb: StackVerb,
  target: StackTarget,
  variables: RunVariables,
): Promise<Result<HelperExit, ProviderError>> {
  const argv = helperArguments(verb, target);
  if (!argv.ok) return err(stackFailure(argv.error, verb, 'permanent', 'not_sent'));
  const path = join(context.sessionRoot, `stack-${target.run}-${verb}.env`);
  const written = context.effects.write(path, environmentText(variables));
  if (!written.ok)
    return err(
      stackFailure(
        problem(errors, 'error_session_environment_unwritable', { path, reason: written.error }),
        verb,
        'permanent',
        'not_sent',
      ),
    );
  return ok(await context.effects.capture(argv.value));
}
