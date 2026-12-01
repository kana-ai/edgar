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
import { stackHelper } from '@edgar/runtime';
import { outputTail } from '../cards/checks';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';
import type { HostEffects } from '../sessions/host';

/** The dedicated user the helper runs as through sudo, never root, whose rootless Docker daemon runs the stacks. */
export const stackUser = 'edgar-stack';

/** The verbs the stack helper runs, the same list as its own; a new verb joins both. */
export const stackVerbs = ['up', 'health', 'down', 'capture'] as const;

/** The folder the helper's capture writes each run's screenshots to, as `<run>/<name>.png`; the stack user owns it and the service user's group reads it. */
export const captureRoot = '/var/lib/edgar-captures';

/** One screenshot capture takes: its name, the loopback port of the run's stack it opens, and the path it opens there. */
export interface StackShot {
  readonly name: string;
  readonly port: number;
  readonly path: string;
}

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

/** What a call to the helper needs: the host's capture, which hands the helper the stack's variables on stdin, how long one call may run before it is killed, and the signal of the step that asked, which kills it sooner. */
export interface HelperContext {
  readonly effects: Pick<HostEffects, 'capture'>;
  readonly callMilliseconds: number;
  readonly stop?: AbortSignal;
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
 * Says why capture cannot take a screenshot, checked the way the helper checks it again: only capture names one, by a plain name, a port from 1 to 65535 and a plain path.
 * @param verb The verb.
 * @param shot The screenshot, given with capture only.
 * @returns The field and the reason, or undefined when the screenshot is sound.
 */
function shotRefusal(
  verb: StackVerb,
  shot: StackShot | undefined,
): { readonly field: string; readonly reason: string } | undefined {
  if ((verb === 'capture') !== (shot !== undefined))
    return { field: 'the screenshot', reason: 'capture, and only capture, names one' };
  if (shot === undefined) return undefined;
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(shot.name))
    return { field: 'the screenshot', reason: 'it is not a screenshot name' };
  if (!Number.isInteger(shot.port) || shot.port < 1 || shot.port > 65_535)
    return { field: 'the port', reason: 'it is not a whole number from 1 to 65535' };
  if (!/^\/[A-Za-z0-9._~/%?=&+-]{0,199}$/.test(shot.path))
    return { field: 'the path', reason: 'it is not a plain path that starts with /' };
  return undefined;
}

/**
 * Names a helper verb that exited with a failure.
 * @param verb The verb.
 * @param target The project, slot and run.
 * @param exit How the helper exited.
 * @returns `error_stack_helper_failed`.
 */
export function helperFailed(
  verb: StackVerb,
  target: StackTarget,
  exit: HelperExit,
): ProviderError {
  const found = problem(errors, 'error_stack_helper_failed', {
    verb,
    project: target.project,
    slot: target.slot,
    code: exit.code,
    output: outputTail(exit.output, []).trim().split('\n').at(-1) ?? '',
  });
  return stackFailure(found, verb, 'permanent', 'bad_answer');
}

/**
 * Builds the sudo call of one helper verb, after checking each value the way the helper checks it again.
 * @param verb The verb.
 * @param target The project, slot and run.
 * @param shot The screenshot capture takes; no other verb takes one.
 * @returns The argv, or `error_stack_call_invalid` naming the value it refuses.
 */
export function helperArguments(
  verb: StackVerb,
  target: StackTarget,
  shot?: StackShot,
): Result<readonly string[], Problem> {
  const refused = (field: string, reason: string) =>
    err(problem(errors, 'error_stack_call_invalid', { field, reason }));
  const wrongShot = shotRefusal(verb, shot);
  if (wrongShot !== undefined) return refused(wrongShot.field, wrongShot.reason);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(target.project))
    return refused('the project', 'it is not a project name');
  if (!Number.isInteger(target.slot) || target.slot < 1 || target.slot > 999)
    return refused('the slot', 'it is not a whole number from 1 to 999');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(target.run))
    return refused('the run', 'it is not a lowercase uuid');
  return ok([
    'sudo',
    '-n',
    '-u',
    stackUser,
    stackHelper,
    verb,
    target.project,
    String(target.slot),
    target.run,
    ...(shot === undefined ? [] : [shot.name, String(shot.port), shot.path]),
  ]);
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
 * Calls one helper verb on a run's stack: runs the helper through sudo as the stack user and hands it the stack's variables on stdin, so no file is shared between the two users; a call still running at its time limit, or once the step that asked is stopped, is killed.
 * @param context The host's capture, the time limit of one call and the asking step's signal.
 * @param verb The verb.
 * @param target The project, slot and run.
 * @param variables The stack's variables.
 * @param shot The screenshot capture takes; no other verb takes one.
 * @returns How the helper exited, why it could not be called, or `error_stack_helper_timed_out`.
 */
export async function callHelper(
  context: HelperContext,
  verb: StackVerb,
  target: StackTarget,
  variables: RunVariables,
  shot?: StackShot,
): Promise<Result<HelperExit, ProviderError>> {
  const argv = helperArguments(verb, target, shot);
  if (!argv.ok) return err(stackFailure(argv.error, verb, 'permanent', 'not_sent'));
  const timeout = AbortSignal.timeout(context.callMilliseconds);
  const signal = context.stop === undefined ? timeout : AbortSignal.any([timeout, context.stop]);
  const exit = await context.effects.capture(argv.value, environmentText(variables), signal);
  if (!timeout.aborted) return ok(exit);
  const minutes = Math.round(context.callMilliseconds / 60_000);
  const { project, slot } = target;
  const found = problem(errors, 'error_stack_helper_timed_out', { verb, project, slot, minutes });
  return err(stackFailure(found, verb, 'permanent', 'sent_without_answer'));
}
