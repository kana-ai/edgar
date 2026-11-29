import type { Project } from '@edgar/configuration';
import { describeThrown, fromPromise, type RunId } from '@edgar/core';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runInUnit, type UnitContext } from './checks';
import type { RunEnvironments } from './environments';
import type { Toolchain } from './toolchains';

/** Readies a new checkout of a project and resolves whether every setup step finished; the signal stops it, and a run's own checkout names its run, which records the tools it was readied with. */
export type Prepare = (
  slot: string,
  project: string,
  signal: AbortSignal,
  run?: RunId,
) => Promise<boolean>;

/** One setup step of a project, as its file lists it. */
type SetupStep = Project['file']['setup'][number];

/**
 * Builds the step that runs a project's setup steps on a new checkout, one after another, each in a session unit like a check, with the same launcher and registry tunnel, the checkout read-only and the project's cache folder, given as EDGAR_PROJECT_CACHE, the one folder it may write. Caching is each command's own job. A step that fails is logged with the end of its output and the next one still runs.
 * @param context What the units run with; without the folder of the project caches nothing runs.
 * @param projects The workspace's projects, which hold the setup steps.
 * @returns The step, which resolves true when the project has no setup steps or all of them finished, and false when one failed, was skipped or was stopped.
 */
export function setupOf(context: UnitContext, projects: readonly Project[]): Prepare {
  const { logger } = context;
  return async (slot, project, signal) => {
    const steps = projects.find((entry) => entry.file.project.name === project)?.file.setup ?? [];
    if (steps.length === 0) return true;
    if (context.projectCaches === undefined) {
      logger.log('warn', 'project setup skipped', { project, reason: 'no cache folder is set' });
      return false;
    }
    const cache = join(context.projectCaches, project);
    const made = await fromPromise(() => mkdir(cache, { recursive: true }), describeThrown);
    if (!made.ok) {
      logger.log('warn', 'project setup skipped', { project, reason: made.error });
      return false;
    }
    let ready = true;
    for (const step of steps) {
      if (signal.aborted) return false;
      ready = (await stepFinished(context, step, slot, project, signal)) && ready;
    }
    return ready;
  };
}

/**
 * Runs one setup step in a session unit and logs how it ended.
 * @param context What the unit runs with.
 * @param step The step.
 * @param slot The checkout.
 * @param project The project's name.
 * @param signal Stops the step.
 * @returns Whether the step exited 0.
 */
async function stepFinished(
  context: UnitContext,
  step: SetupStep,
  slot: string,
  project: string,
  signal: AbortSignal,
): Promise<boolean> {
  const { logger } = context;
  const exit = await runInUnit(context, { ...step, folder: slot, project, setup: true }, signal);
  if (exit.ok && exit.value.exitCode === 0) {
    logger.log('info', 'project setup finished', { project, step: step.name });
    return true;
  }
  if (exit.ok)
    logger.log('warn', 'project setup failed', {
      project,
      step: step.name,
      code: exit.value.exitCode,
      output: exit.value.output ?? '',
    });
  else
    logger.log('warn', 'project setup failed', {
      project,
      step: step.name,
      reason: exit.error.code,
    });
  return false;
}

/**
 * Readies a new checkout: its toolchains first, since setup steps build with them, then its project's setup steps, then, for a run's own checkout, the run's slot environment, which the run's checks get again when this one failed.
 * @param toolchains Readies the checkout's toolchains.
 * @param setup Runs the project's setup steps.
 * @param environments The runs' slot environments, none on a worker that gives none.
 * @returns The step, which resolves true when the setup steps finished and the run's environment, if any, was acquired.
 */
export function prepareOf(
  toolchains: Toolchain,
  setup: Prepare,
  environments?: RunEnvironments,
): Prepare {
  return async (slot, project, signal, run) => {
    await toolchains(slot, project, run);
    const ready = await setup(slot, project, signal);
    if (run === undefined || environments === undefined) return ready;
    const acquired = await environments.acquire({ project, runId: run, checkout: slot, signal });
    return ready && acquired.ok;
  };
}
