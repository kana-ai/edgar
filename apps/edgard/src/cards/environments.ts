import {
  err,
  ok,
  problem,
  type EnvironmentLease,
  type EnvironmentRequest,
  type Problem,
  type Result,
  type RunId,
  type SlotEnvironment,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import type { Logger } from '../process/logger';

/** The variables a slot environment gives a run's units. */
export type RunVariables = Readonly<Record<string, string>>;

/** Holds each run's slot environment on this worker: acquired once, shared by the run's session and check units, released once. */
export interface RunEnvironments {
  /** Acquires the run's environment from its project's provider, or none when the project names no provider; a second call for the run gets the first one's lease, and a failed acquire is asked again next time. */
  readonly acquire: (request: EnvironmentRequest) => Promise<Result<RunVariables, Problem>>;
  /** Acquires the run's environment from its project's provider again, even when this worker holds its lease, so one that runs the checkout's code runs it as it is now; when that fails, the lease held before stays, to be given back. */
  readonly fresh: (request: EnvironmentRequest) => Promise<Result<RunVariables, Problem>>;
  /** The variables of the run's lease this worker holds, none when it holds none. */
  readonly known: (run: RunId) => RunVariables;
  /** Gives back the run's lease, once; a run with no lease on this worker has nothing to give back. */
  readonly release: (run: RunId) => Promise<void>;
  /** Gives back the lease of a run that waits long with nothing running, and remembers the run, so its next session acquires again. */
  readonly idle: (run: RunId) => Promise<void>;
  /** Acquires again the environment of a run that gave its lease back while it waited, before its next session; any other run keeps what it holds, none when it holds none. */
  readonly resume: (request: EnvironmentRequest) => Promise<Result<RunVariables, Problem>>;
}

/** The variables a provider may hand a unit: upper snake names, and values that fit one line of a unit's environment file. */
const Variables = z.record(
  z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use an upper snake case name'),
  z.string().regex(/^[^\n\r\0]*$/, 'use a value with no line break'),
);

/**
 * Asks a provider for a run's lease and checks its variables.
 * @param provider The project's slot environment.
 * @param request The run's request.
 * @returns The lease, `error_slot_environment_busy` when the provider refused before starting anything and a later acquire may get one, such as a stack pool that is full, or `error_slot_environment_failed` naming the provider's code or the bad variable.
 */
async function leaseOf(
  provider: SlotEnvironment,
  request: EnvironmentRequest,
): Promise<Result<EnvironmentLease, Problem>> {
  const failed = (reason: string, busy = false) =>
    err(
      problem(errors, busy ? 'error_slot_environment_busy' : 'error_slot_environment_failed', {
        run: request.runId,
        project: request.project,
        reason,
      }),
    );
  const lease = await provider.acquire(request);
  if (!lease.ok) {
    const { code, message, retry, progress } = lease.error;
    return failed(`${code}: ${message}`, retry === 'temporary' && progress === 'not_sent');
  }
  const parsed = Variables.safeParse(lease.value.variables);
  if (parsed.success) return lease;
  const released = await lease.value.release();
  const issue = parsed.error.issues[0];
  const named = `${issue?.path.map(String).join('.') ?? 'a variable'}: ${issue?.message ?? 'invalid'}`;
  return failed(released.ok ? named : `${named}; its release failed with ${released.error.code}`);
}

/**
 * Wraps a slot remover so a run's slot environment is given back before its slot goes.
 * @param environments What gives back a run's slot environment, such as the runs' slot environments or the stacks.
 * @param remove Removes a run's slot.
 * @returns The remover.
 */
export function releaseBefore(
  environments: Pick<RunEnvironments, 'release'>,
  remove: (run: RunId) => Promise<void>,
): (run: RunId) => Promise<void> {
  return async (run) => {
    await environments.release(run);
    await remove(run);
  };
}

/**
 * Adds to a worker's run environments the runs that gave their lease back while they waited: each is remembered until it acquires again or its lease is released for good, and its next session acquires again.
 * @param base The run environments.
 * @returns The same environments, with `idle` and `resume`.
 */
function withResumes(base: Omit<RunEnvironments, 'idle' | 'resume'>): RunEnvironments {
  const resumes = new Set<RunId>();
  const kept =
    (take: RunEnvironments['acquire']): RunEnvironments['acquire'] =>
    async (request) => {
      const lease = await take(request);
      if (lease.ok) resumes.delete(request.runId);
      return lease;
    };
  const acquire = kept(base.acquire);
  return {
    acquire,
    fresh: kept(base.fresh),
    known: base.known,
    release: async (run) => {
      resumes.delete(run);
      await base.release(run);
    },
    idle: async (run) => {
      await base.release(run);
      resumes.add(run);
    },
    resume: (request) =>
      resumes.has(request.runId)
        ? acquire(request)
        : Promise.resolve(ok(base.known(request.runId))),
  };
}

/**
 * Builds the slot environments of a worker's runs.
 * shortcut: leases live in this worker's memory, so a lease acquired before a restart is released only when the provider hands it back to a later acquire of the run, or, for a stack, when the run has ended and another run leases its slot; store leases with the run if other providers need it. The runs that gave their lease back while they waited are kept in this memory too, so after a restart such a run's sessions get no variables until its next checks acquire again; store them with the run if a stack must reach every session.
 * @param providers The slot environment of each project that names one, by project name.
 * @param logger Where a failed acquire or release is logged.
 * @returns The run environments.
 */
export function runEnvironments(
  providers: ReadonlyMap<string, SlotEnvironment>,
  logger: Logger,
): RunEnvironments {
  const leases = new Map<RunId, Promise<Result<EnvironmentLease, Problem>>>();
  const held = new Map<RunId, RunVariables>();
  const acquire = async (request: EnvironmentRequest): Promise<Result<RunVariables, Problem>> => {
    const provider = providers.get(request.project);
    if (provider === undefined) return ok({});
    const pending = leases.get(request.runId) ?? leaseOf(provider, request);
    leases.set(request.runId, pending);
    const lease = await pending;
    if (lease.ok) {
      if (leases.get(request.runId) === pending) held.set(request.runId, lease.value.variables);
      return ok(lease.value.variables);
    }
    if (leases.get(request.runId) === pending) leases.delete(request.runId);
    const { code, message: reason } = lease.error;
    logger.log('warn', 'slot environment failed', { run: request.runId, code, reason });
    return lease;
  };
  const fresh = async (request: EnvironmentRequest): Promise<Result<RunVariables, Problem>> => {
    const before = leases.get(request.runId);
    leases.delete(request.runId);
    const lease = await acquire(request);
    if (!lease.ok && before !== undefined && !leases.has(request.runId))
      leases.set(request.runId, before);
    return lease;
  };
  const release = async (run: RunId): Promise<void> => {
    const pending = leases.get(run);
    if (pending === undefined) return;
    leases.delete(run);
    held.delete(run);
    const lease = await pending;
    if (!lease.ok) return;
    const released = await lease.value.release();
    if (!released.ok)
      logger.log('warn', 'slot environment release failed', { run, code: released.error.code });
  };
  return withResumes({ acquire, fresh, known: (run) => held.get(run) ?? {}, release });
}
