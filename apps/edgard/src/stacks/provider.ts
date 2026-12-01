import type { Project } from '@edgar/configuration';
import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type EnvironmentLease,
  type EnvironmentRequest,
  type EvidenceProvider,
  type Problem,
  type Problems,
  type ProviderError,
  type Result,
  type RunId,
  type SlotEnvironment,
} from '@edgar/core';
import type { Database, DatabaseFailure } from '@edgar/database';
import { readFile, statfs } from 'node:fs/promises';
import { freemem } from 'node:os';
import { outputTail } from '../cards/checks';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import {
  callHelper,
  helperFailed,
  notHealthyYet,
  portsPublic,
  stackFailure,
  type HelperContext,
  type HelperExit,
  type StackTarget,
} from './helper';
import { freeSlot, heldLease, leaseSlot, teamRun } from './leases';
import { readCapture, screenshotEvidence, screenshotMount } from './screenshots';
import { portsProblem, stackVariables, type StackSection } from './template';

/** The free disk and memory of the host, in bytes. */
export interface HostRoom {
  readonly diskBytes: number;
  readonly memoryBytes: number;
}

/** What a worker's stacks are built from: the database the leases live in, the host's capture, the host's free room, how long to wait between two health checks, and the logger. */
export interface StackContext extends HelperContext {
  readonly database: Database;
  readonly room: () => Promise<HostRoom>;
  readonly pauseMilliseconds: number;
  readonly logger: Logger;
}

/** A worker's stacks: the slot environment of each project with `[stack]`, by project name, the release of a run's stack by its stored lease, which a restarted worker still finds, and the evidence provider of their screenshots, by mount id, when a project takes any. */
export interface Stacks {
  readonly providers: ReadonlyMap<string, SlotEnvironment>;
  readonly release: (run: RunId) => Promise<void>;
  readonly evidence: ReadonlyMap<string, EvidenceProvider>;
}

/** The stacks of a worker that runs none. */
export const noStacks: Stacks = {
  providers: new Map(),
  release: async () => undefined,
  evidence: new Map(),
};

/** A gibibyte, the unit of `[stack.needs]`. */
const gigabyte = 1024 ** 3;

/**
 * Reads the free disk and memory of the host: the disk under /var/lib, where Docker keeps its images and volumes by default, and the memory the kernel says is available.
 * shortcut: a value the host does not let edgard read counts as plenty, so it refuses no lease; read Docker's own data root if a host keeps it elsewhere.
 * @returns The free room.
 */
export async function hostRoom(): Promise<HostRoom> {
  const disk = await fromPromise(() => statfs('/var/lib'), describeThrown);
  const memory = await fromPromise(() => readFile('/proc/meminfo', 'utf8'), describeThrown);
  const available = memory.ok ? /^MemAvailable:\s+(\d+) kB$/m.exec(memory.value)?.[1] : undefined;
  return {
    diskBytes: disk.ok ? disk.value.bavail * disk.value.bsize : Number.POSITIVE_INFINITY,
    memoryBytes: available === undefined ? freemem() : Number(available) * 1024,
  };
}

/**
 * Names a database failure of a stack's lease as the outside call it is.
 * @param failure The database failure.
 * @param operation The step that failed.
 * @returns The provider error.
 */
function leaseFailed(failure: DatabaseFailure, operation: string): ProviderError {
  return stackFailure(failure, operation, failure.retry, failure.progress);
}

/**
 * Names a stack the helper took down because it published a port beyond loopback.
 * @param target The project, slot and run.
 * @param exit How the helper exited, naming the ports.
 * @returns `error_stack_ports_public`.
 */
function publicPorts(target: StackTarget, exit: HelperExit): ProviderError {
  const ports = outputTail(exit.output, []).trim().split('\n').at(-1) ?? '';
  const found = problem(errors, 'error_stack_ports_public', { project: target.project, ports });
  return stackFailure(found, 'up', 'permanent', 'bad_answer');
}

/**
 * Finds the need of one more stack that the host's free room cannot meet.
 * @param project The project's name.
 * @param needs The project's `[stack.needs]`.
 * @param room The host's free room.
 * @returns `error_stack_room_short`, or undefined when the stack fits.
 */
function roomShort(
  project: string,
  needs: StackSection['needs'],
  room: HostRoom,
): ProviderError | undefined {
  const checks = [
    { resource: 'disk', need: needs.disk_gb, free: room.diskBytes },
    { resource: 'memory', need: needs.memory_gb, free: room.memoryBytes },
  ];
  const short = checks.find((check) => check.need * gigabyte > check.free);
  if (short === undefined) return undefined;
  const { resource, need } = short;
  const free = Math.floor(short.free / gigabyte);
  const found: Problem = problem(errors, 'error_stack_room_short', {
    project,
    resource,
    need,
    free,
  });
  return stackFailure(found, 'lease', 'temporary', 'not_sent');
}

/** One project's stack: its name and its `[stack]`. */
interface ProjectStack {
  readonly project: string;
  readonly stack: StackSection;
}

/**
 * Gets the slot of a run the team started: the one its stored lease holds, or, once the host has room for one more stack, the lowest free slot of the project's pool. A run an outside author started gets none, since its stack would run the run's code with the network the run's units lack.
 * @param context The stacks' context.
 * @param target The project and its `[stack]`.
 * @param run The run.
 * @returns The slot, `error_stack_untrusted`, `error_stack_room_short`, `error_stack_pool_full`, or the database failure.
 */
async function slotOf(
  context: StackContext,
  target: ProjectStack,
  run: RunId,
): Promise<Result<number, ProviderError>> {
  const { project, stack } = target;
  const trusted = await teamRun(context.database, run);
  if (!trusted.ok) return err(leaseFailed(trusted.error, 'lease'));
  if (!trusted.value) {
    const refused = problem(errors, 'error_stack_untrusted', { project, run });
    return err(stackFailure(refused, 'lease', 'permanent', 'not_sent'));
  }
  const held = await heldLease(context.database, run);
  if (!held.ok) return err(leaseFailed(held.error, 'lease'));
  if (held.value !== undefined) return ok(held.value.slot);
  const short = roomShort(project, stack.needs, await context.room());
  if (short !== undefined) return err(short);
  const taken = await leaseSlot(context.database, { project, run, pool: stack.pool });
  if (!taken.ok) return err(leaseFailed(taken.error, 'lease'));
  if (taken.value !== undefined) return ok(taken.value);
  const full = problem(errors, 'error_stack_pool_full', { project, pool: stack.pool });
  return err(stackFailure(full, 'lease', 'temporary', 'not_sent'));
}

/**
 * Asks the helper for a stack's health until it is healthy or the timeout runs out.
 * @param context The stacks' context.
 * @param target The project, slot and run.
 * @param variables The stack's variables.
 * @param wait The seconds the stack may take, and the signal that stops the wait.
 * @returns Nothing once healthy, `error_stack_unhealthy`, or `error_stack_helper_failed` when the helper fails.
 */
async function healthOf(
  context: StackContext,
  target: StackTarget,
  variables: RunVariables,
  wait: { readonly seconds: number; readonly signal: AbortSignal },
): Promise<Result<void, ProviderError>> {
  const deadline = Date.now() + wait.seconds * 1000;
  for (;;) {
    const health = await callHelper(context, 'health', target, variables);
    if (!health.ok) return health;
    if (health.value.code === 0) return ok(undefined);
    if (health.value.code !== notHealthyYet)
      return err(helperFailed('health', target, health.value));
    if (Date.now() >= deadline || wait.signal.aborted) break;
    await Bun.sleep(context.pauseMilliseconds);
  }
  const { project, slot } = target;
  const found = problem(errors, 'error_stack_unhealthy', { project, slot, seconds: wait.seconds });
  return err(stackFailure(found, 'health', 'temporary', 'sent_without_answer'));
}

/**
 * Takes down a run's stack and frees its slot, from the lease the database holds; the slot is freed even when the helper fails, since the next stack on it reuses the same compose project.
 * @param context The stacks' context.
 * @param stacks The `[stack]` of each project, by name.
 * @param run The run.
 * @returns Nothing, nothing for a run with no lease, `error_stack_helper_failed`, or the database failure.
 */
async function releaseStack(
  context: StackContext,
  stacks: ReadonlyMap<string, StackSection>,
  run: RunId,
): Promise<Result<void, ProviderError>> {
  const held = await heldLease(context.database, run);
  if (!held.ok) return err(leaseFailed(held.error, 'down'));
  if (held.value === undefined) return ok(undefined);
  const target = { ...held.value, run };
  const stack = stacks.get(target.project);
  const variables = stack === undefined ? {} : stackVariables(stack, target.slot);
  const down = await callHelper(context, 'down', target, variables);
  const freed = await freeSlot(context.database, run);
  if (!freed.ok) return err(leaseFailed(freed.error, 'down'));
  if (!down.ok) return down;
  return down.value.code === 0 ? ok(undefined) : err(helperFailed('down', target, down.value));
}

/**
 * Starts a run's stack: leases its slot, runs up, waits for health, and hands back the slot's variables.
 * @param context The stacks' context.
 * @param stacks The `[stack]` of each project, by name.
 * @param target The run's project and its `[stack]`.
 * @param request The run's request.
 * @returns The lease, whose release takes the stack down, or why the run gets no stack.
 */
async function acquireStack(
  context: StackContext,
  stacks: ReadonlyMap<string, StackSection>,
  target: ProjectStack,
  request: EnvironmentRequest,
): Promise<Result<EnvironmentLease, ProviderError>> {
  const slot = await slotOf(context, target, request.runId);
  if (!slot.ok) return slot;
  const stackTarget = { project: target.project, slot: slot.value, run: request.runId };
  const variables = stackVariables(target.stack, slot.value);
  const up = await callHelper(context, 'up', stackTarget, variables);
  if (!up.ok) return up;
  if (up.value.code === portsPublic) return err(publicPorts(stackTarget, up.value));
  if (up.value.code !== 0) return err(helperFailed('up', stackTarget, up.value));
  const wait = { seconds: target.stack.health_timeout_seconds, signal: request.signal };
  const healthy = await healthOf(context, stackTarget, variables, wait);
  if (!healthy.ok) return healthy;
  return ok({ variables, release: () => releaseStack(context, stacks, request.runId) });
}

/**
 * Builds the stacks of a worker's runs from each project's `[stack]`, once every pool's ports are sound.
 * @param projects The workspace's projects.
 * @param context The stacks' context.
 * @returns The stacks, or one `error_stack_ports_clash` per project whose slots would share a port.
 */
export function stackEnvironments(
  projects: readonly Project[],
  context: StackContext,
): Result<Stacks, Problems> {
  const stacks = new Map<string, StackSection>();
  for (const { file } of projects)
    if (file.stack !== undefined) stacks.set(file.project.name, file.stack);
  const problems = [...stacks].flatMap(([project, stack]) => portsProblem(project, stack) ?? []);
  if (problems.length > 0) return err(problems);
  const providers = new Map<string, SlotEnvironment>();
  for (const [project, stack] of stacks)
    providers.set(project, {
      acquire: (request) => acquireStack(context, stacks, { project, stack }, request),
    });
  const release = async (run: RunId): Promise<void> => {
    const released = await releaseStack(context, stacks, run);
    if (!released.ok) {
      const { code, message: reason } = released.error;
      context.logger.log('warn', 'stack release failed', { run, code, reason });
    }
  };
  const shooting = [...stacks.values()].some((stack) => stack.screenshots.length > 0);
  const screenshots = screenshotEvidence(stacks, {
    effects: context.effects,
    callMilliseconds: context.callMilliseconds,
    held: (run) => heldLease(context.database, run),
    read: readCapture,
    logger: context.logger,
  });
  const evidence = new Map(shooting ? [[screenshotMount, screenshots]] : []);
  return ok({ providers, release, evidence });
}
