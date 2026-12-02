import {
  describeThrown,
  protectedPaths,
  err,
  fromPromise,
  ok,
  problem,
  type EvidenceProvider,
  type EvidenceRequest,
  type ProviderError,
  type Result,
  type RunEvidence,
  runId,
  type RunId,
} from '@edgar/core';
import type { DatabaseFailure } from '@edgar/database';
import { basename, join } from 'node:path';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import {
  callHelper,
  captureRoot,
  helperFailed,
  stackFailure,
  type HelperContext,
  type StackTarget,
} from './helper';
import type { StackLease } from './leases';
import { stackVariables, type StackSection } from './template';

/** The mount id the screenshots of the stacks give their evidence under. */
export const screenshotMount = 'stack-screenshots';

/** What the screenshots of a worker's stacks need: the host's capture, the lease a run holds, a reader of the files the helper wrote, and the logger that keeps why a screenshot failed. */
export interface ScreenshotContext extends HelperContext {
  readonly held: (run: RunId) => Promise<Result<StackLease | undefined, DatabaseFailure>>;
  readonly read: (path: string) => Promise<Result<Uint8Array, string>>;
  readonly logger: Logger;
}

/** One `[[stack.screenshots]]` entry. */
type Screenshot = StackSection['screenshots'][number];

/**
 * Reads a file the helper's capture wrote.
 * @param path The file.
 * @returns Its bytes, or why it cannot be read.
 */
export function readCapture(path: string): Promise<Result<Uint8Array, string>> {
  return fromPromise(() => Bun.file(path).bytes(), describeThrown);
}

/**
 * Takes one screenshot of a run's stack and reads the image the helper wrote.
 * @param context The screenshots' context.
 * @param target The project, slot and run.
 * @param variables The stack's variables, which hold the screenshot's port.
 * @param shot The screenshot.
 * @returns The image as an evidence file, `error_stack_helper_failed`, `error_stack_capture_unreadable`, or why the helper cannot be called.
 */
async function shotOf(
  context: ScreenshotContext,
  target: StackTarget,
  variables: RunVariables,
  shot: Screenshot,
): Promise<Result<RunEvidence['files'][number], ProviderError>> {
  const port = Number(variables[shot.port_variable]);
  const taken = await callHelper(context, 'capture', target, variables, { ...shot, port });
  if (!taken.ok) return taken;
  if (taken.value.code !== 0) return err(helperFailed('capture', target, taken.value));
  const name = `${shot.name}.png`;
  const bytes = await context.read(join(captureRoot, target.run, name));
  if (bytes.ok) return ok({ name, contents: bytes.value });
  const { project } = target;
  const found = problem(errors, 'error_stack_capture_unreadable', {
    name,
    project,
    reason: bytes.error,
  });
  return err(stackFailure(found, 'capture', 'permanent', 'bad_answer'));
}

/**
 * Keeps the screenshots a change calls for: each with no `paths`, and each with a path glob the change touched.
 * @param shots The project's screenshots.
 * @param request The run asking, with its checkout and the paths it changed.
 * @returns The screenshots to take, in order.
 */
function touchedShots(shots: readonly Screenshot[], request: EvidenceRequest): Screenshot[] {
  return shots.filter(
    (shot) =>
      shot.paths === undefined ||
      protectedPaths(request.checkout, shot.paths, request.changedPaths).length > 0,
  );
}

/**
 * Logs why a run's screenshot, or all of them, could not be taken, since the pull request shows only the code.
 * @param context The screenshots' context.
 * @param run The run.
 * @param failure The failure.
 * @param shot The screenshot that failed, or none when the whole set did.
 * @returns The failure.
 */
function warned(
  context: ScreenshotContext,
  run: RunId,
  failure: ProviderError,
  shot?: string,
): ProviderError {
  const named = shot === undefined ? {} : { shot };
  const fields = { run, ...named, code: failure.code, reason: failure.message };
  context.logger.log('warn', 'stack screenshot failed', fields);
  return failure;
}

/**
 * Names the run whose lease and stack a run's screenshots use: the run its checkout is named by, which is the run a retry retries, as the checks do.
 * @param request The run asking.
 * @returns The run its checkout is named by, or the run asking when the folder names none.
 */
function holderOf(request: EvidenceRequest): RunId {
  const named = runId.safeParse(basename(request.checkout));
  return named.success ? named.data : request.runId;
}

/**
 * Takes the screenshots of a run's stack once it is healthy, and shows them as a section that refers to each image as `evidence:<name>.png` and names each one it could not take with its code. A screenshot with `paths` is taken only when the change touched one of them. A retry uses the lease and stack of the run it retries, whose checkout it works in. A run that holds no lease, such as one an outside author started, or whose change touched no screenshot's paths, shows nothing and runs nothing. Every helper call stops with the step that asked, and each failure is logged with its full text.
 * @param stacks The `[stack]` of each project, by name.
 * @param context The screenshots' context.
 * @param request The run asking.
 * @returns The evidence, or the failure when the stack is not healthy or no screenshot was taken.
 */
async function screenshotsOf(
  stacks: ReadonlyMap<string, StackSection>,
  context: ScreenshotContext,
  request: EvidenceRequest,
): Promise<Result<RunEvidence, ProviderError>> {
  const run = request.runId;
  const holder = holderOf(request);
  const held = await context.held(holder);
  if (!held.ok) {
    const { retry, progress } = held.error;
    return err(warned(context, run, stackFailure(held.error, 'capture', retry, progress)));
  }
  const stack = held.value === undefined ? undefined : stacks.get(held.value.project);
  const shots = touchedShots(stack?.screenshots ?? [], request);
  if (held.value === undefined || stack === undefined || shots.length === 0)
    return ok({ section: '', files: [] });
  const target = { project: held.value.project, slot: held.value.slot, run: holder };
  const variables = stackVariables(stack, target.slot);
  const stopping = { ...context, stop: request.signal };
  const health = await callHelper(stopping, 'health', target, variables);
  if (!health.ok) return err(warned(context, run, health.error));
  if (health.value.code !== 0)
    return err(warned(context, run, helperFailed('health', target, health.value)));
  const files: RunEvidence['files'] = [];
  const images: string[] = [];
  const missed: string[] = [];
  let first: ProviderError | undefined;
  for (const shot of shots) {
    const taken = await shotOf(stopping, target, variables, shot);
    if (taken.ok) {
      files.push(taken.value);
      images.push(`![${shot.name}](evidence:${taken.value.name})`);
      continue;
    }
    const failure = warned(context, run, taken.error, shot.name);
    first ??= failure;
    missed.push(`- ${shot.name} was not taken (\`${taken.error.code}\`).`);
  }
  if (first !== undefined && files.length === 0) return err(first);
  const notes = missed.length === 0 ? [] : ['', ...missed];
  return ok({ section: ['### Screenshots', '', ...images, ...notes].join('\n'), files });
}

/**
 * Builds the evidence provider that takes the screenshots each project's `[stack]` lists.
 * @param stacks The `[stack]` of each project, by name.
 * @param context The screenshots' context.
 * @returns The provider.
 */
export function screenshotEvidence(
  stacks: ReadonlyMap<string, StackSection>,
  context: ScreenshotContext,
): EvidenceProvider {
  return { collect: (request) => screenshotsOf(stacks, context, request) };
}
