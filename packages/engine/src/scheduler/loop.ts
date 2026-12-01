import {
  ok,
  workerId,
  type CallFailure,
  type Problem,
  type ProjectId,
  type Result,
  type WorkerId,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseURL,
} from '@edgar/database';
import { sql } from 'kysely';
import { drain } from '../delivery/drain';
import { outboxLane, type OutboxMessage, type OutboxSent } from '../delivery/outbox';
import { outwardRedactor } from '../delivery/owe';
import { owedLane, type OwedTarget } from '../delivery/owed';
import { keptFiled } from '../feeds/lanes';
import type { SpendCaps } from '../budget/caps';
import type { AgentPort } from '../steps/port';
import type { Workflow } from '../steps/define';
import { claimRuns, type StageCap } from '../store/claim';
import { adoptRuns } from './adopt';
import { holdRun, type EngineLog, type HolderContext } from './holder';
import { reap } from './reaper';
import { purgeExpired, type ReadRetention } from './retention';
import { summarizeDay } from './summary';
import { noticeSilentFeeds } from '../feeds/silent';
import { pauseBarrenFeeds } from '../feeds/barren';
import type { RunPage } from '../delivery/notify';
import { openWaker, pause, wakeDue, type Waker } from './wake';

/** Everything the engine of one process needs; `agents` reaches the runtimes, and a workflow with an agent step needs it; `retention` rereads the workspace's retention setting on each pass; `secrets` are the credential values every outbox message and owed write is redacted of just before it is sent, beside the key shapes. */
export interface EngineOptions {
  readonly database: Database;
  readonly url: DatabaseURL;
  readonly release: string;
  readonly workflows: readonly Workflow[];
  readonly slots: number;
  readonly deliver: (
    message: OutboxMessage,
    signal: AbortSignal,
  ) => Promise<Result<OutboxSent, CallFailure>>;
  readonly owed: OwedTarget;
  readonly secrets: readonly string[];
  readonly signal: AbortSignal;
  readonly log: EngineLog;
  readonly retention: ReadRetention;
  readonly agents?: AgentPort;
  /** At most so many runs of a workflow held at once before a stage, such as card runs in triage. */
  readonly cap?: StageCap;
  /** Whether this worker has room to start runs, such as free disk; without it, it always has. */
  readonly room?: () => boolean;
  /** The workspace's money caps of the UTC day and month; once one is reached, runs that never started wait. */
  readonly spend?: SpendCaps;
  /** Links a run to its page in the web console, for what a run's card is told when it ends. */
  readonly runPage?: RunPage;
}

/** A running engine: its worker, the passes that have not succeeded lately, and the promise that settles once it stopped. */
export interface Engine {
  readonly workerId: WorkerId;
  readonly lagging: () => readonly Pass[];
  readonly stopped: Promise<void>;
}

/** How often each background pass runs, in milliseconds. */
export const engineIntervals = {
  claimFallback: 1_000,
  reap: 5_000,
  adopt: 10_000,
  wake: 1_000,
  drain: 2_000,
  retentionStart: 60_000,
  retention: 86_400_000,
  daily: 600_000,
} as const;

/** How many finished runs one retention transaction deletes, and how many transactions one pass runs at most. */
const retentionBounds = { batch: 500, maxBatches: 20 } as const;

/** One background pass of the engine. */
export type Pass = 'claim' | 'reap' | 'adopt' | 'wake' | 'outbox' | 'owed' | 'retention' | 'daily';

/** How long after its last success a pass counts as lagging, in milliseconds; a drain pass sends at most one batch of 20 rows, each bounded to 20 seconds. */
const healthWindows = {
  claim: engineIntervals.claimFallback * 10,
  reap: engineIntervals.reap * 10,
  adopt: engineIntervals.adopt * 10,
  wake: engineIntervals.wake * 10,
  outbox: 600_000,
  owed: 600_000,
  retention: engineIntervals.retentionStart + engineIntervals.retention * 2,
  daily: engineIntervals.daily * 10,
} as const satisfies Record<Pass, number>;

/** When each pass last succeeded, by this process's clock; each pass writes only its own entry. */
type LastSuccess = Record<Pass, number>;

/**
 * Lists the passes whose last success is older than their window.
 * @param lastSuccess When each pass last succeeded.
 * @param now The time now.
 * @returns The lagging passes, empty when the engine is healthy.
 */
export function laggingPasses(lastSuccess: Readonly<LastSuccess>, now: number): readonly Pass[] {
  const passes = [
    'claim',
    'reap',
    'adopt',
    'wake',
    'outbox',
    'owed',
    'retention',
    'daily',
  ] as const satisfies readonly Pass[];
  return passes.filter((pass) => now - lastSuccess[pass] > healthWindows[pass]);
}

/**
 * Runs a pass now and then again after each interval, until the signal aborts; a failed pass is logged and tried again next time, a pass that succeeded records when.
 * @param name The pass.
 * @param milliseconds The interval.
 * @param options The engine options and the last successes.
 * @param work The pass.
 * @returns Once the signal aborted.
 */
async function every(
  name: Pass,
  milliseconds: number,
  options: EngineOptions & { readonly lastSuccess: LastSuccess },
  work: () => Promise<Result<unknown, Problem>>,
): Promise<void> {
  while (!options.signal.aborted) {
    const result = await work();
    if (result.ok) options.lastSuccess[name] = Date.now();
    if (!result.ok)
      options.log('warn', 'engine pass failed', { pass: name, code: result.error.code });
    await pause(milliseconds, options.signal);
  }
}

/**
 * Claims runs into free slots and holds each one, none while the worker has no room; waits for a notification, a holder letting go, or the fallback timer only when nothing was claimed or every slot is taken.
 * @param options The engine options and the last successes.
 * @param worker This process's worker.
 * @param waker The wake listener.
 * @param active The live holders.
 * @returns Once the signal aborted and every holder let go.
 */
async function claimLoop(
  options: EngineOptions & { readonly lastSuccess: LastSuccess },
  worker: WorkerId,
  waker: Waker,
  active: Set<Promise<void>>,
): Promise<void> {
  const context: HolderContext = {
    database: options.database,
    release: options.release,
    workflows: new Map(options.workflows.map((workflow) => [workflow.name, workflow])),
    shutdown: options.signal,
    random: Math.random,
    log: options.log,
    ...(options.agents === undefined ? {} : { agents: options.agents }),
    ...(options.runPage === undefined ? {} : { runPage: options.runPage }),
  };
  const rotation: { after: ProjectId | null } = { after: null };
  while (!options.signal.aborted) {
    const free = (options.room?.() ?? true) ? options.slots - active.size : 0;
    const claimed = await transaction(options.database, async (open) =>
      ok(
        free > 0
          ? await claimRuns(open, {
              workerId: worker,
              free,
              after: rotation.after,
              workflows: options.workflows,
              release: options.release,
              cap: options.cap,
              spend: options.spend,
            })
          : [],
      ),
    );
    if (claimed.ok) options.lastSuccess.claim = Date.now();
    if (!claimed.ok)
      options.log('warn', 'engine pass failed', { pass: 'claim', code: claimed.error.code });
    const runs = claimed.ok ? claimed.value : [];
    for (const run of runs) {
      const holder: Promise<void> = holdRun(context, run.fence).finally(() => {
        active.delete(holder);
        waker.wake();
      });
      active.add(holder);
    }
    rotation.after = claimed.ok ? (runs.at(-1)?.projectId ?? null) : rotation.after;
    if (runs.length === 0 || active.size >= options.slots) await waker.next(options.signal);
  }
  await Promise.all(active);
}

/**
 * Registers this process as a worker.
 * @param options The engine options.
 * @returns The worker id, or the database failure.
 */
async function register(options: EngineOptions): Promise<Result<WorkerId, DatabaseFailure>> {
  return transaction(options.database, async (open) => {
    const row = await open
      .insertInto('workers')
      .values({ release: options.release, pid: process.pid, slots: options.slots })
      .returning('id')
      .executeTakeFirstOrThrow();
    return ok(workerId.parse(row.id));
  });
}

/**
 * Marks this process's worker stopped; a failure is only logged, since nothing reads the mark to decide.
 * @param options The engine options.
 * @param worker This process's worker.
 * @returns Once marked or logged.
 */
async function markStopped(options: EngineOptions, worker: WorkerId): Promise<void> {
  const marked = await transaction(options.database, async (open) =>
    ok(
      await open
        .updateTable('workers')
        .set({ stopped_at: sql<Date>`now()` })
        .where('id', '=', worker)
        .execute(),
    ),
  );
  if (!marked.ok)
    options.log('warn', 'worker not marked stopped', { worker, code: marked.error.code });
}

/**
 * Adopts or fails the runs left under an older workflow fingerprint, by a deploy or by a retry of a run from before it, and logs the counts when there were any.
 * @param options The engine options.
 * @returns The pass's result.
 */
async function adoptStranded(options: EngineOptions): ReturnType<typeof adoptRuns> {
  const adopted = await adoptRuns(options.database, options);
  if (adopted.ok && adopted.value.adopted + adopted.value.failed > 0)
    options.log('info', 'in-flight runs adopted', { ...adopted.value });
  if (!adopted.ok) options.log('warn', 'in-flight runs not adopted', { code: adopted.error.code });
  return adopted;
}

/**
 * Runs the adopt pass again after each interval, so a run an older definition starts after this worker started, such as a retry, is adopted too.
 * @param options The engine options and the last successes.
 * @returns Once the signal aborted.
 */
async function adoptAgain(
  options: EngineOptions & { readonly lastSuccess: LastSuccess },
): Promise<void> {
  await pause(engineIntervals.adopt, options.signal);
  await every('adopt', engineIntervals.adopt, options, async () => adoptStranded(options));
}

/**
 * Runs the daily pass: queues the day's summary of runs when it is due, then a notice for each feed that went silent, then pauses each feed whose last cards changed nothing.
 * @param database The typed database.
 * @returns Nothing, or the database failure of the first part that failed.
 */
async function daily(database: Database): Promise<Result<void, DatabaseFailure>> {
  const now = new Date();
  const summarized = await summarizeDay(database, now);
  if (!summarized.ok) return summarized;
  const silent = await noticeSilentFeeds(database, now);
  if (!silent.ok) return silent;
  return pauseBarrenFeeds(database);
}

/**
 * Counts every pass as having succeeded at one time, as the engine does when it starts.
 * @param now The time.
 * @returns The last successes.
 */
function succeededAt(now: number): LastSuccess {
  return {
    claim: now,
    reap: now,
    adopt: now,
    wake: now,
    outbox: now,
    owed: now,
    retention: now,
    daily: now,
  };
}

/**
 * Starts the engine: opens the wake listener, registers the worker, adopts or fails the runs a deploy stranded, then runs the claim loop, the reaper, the waker, both delivery drains, the daily summary with the silent-feed notices and the pause of feeds whose cards changed nothing, and, from shortly after start, the daily retention pass until the signal aborts.
 * @param options The engine options; aborting `signal` stops it, and `stopped` settles once every holder let go.
 * @returns The running engine, or the database failure that kept it from starting.
 */
export async function startEngine(
  options: EngineOptions,
): Promise<Result<Engine, DatabaseFailure>> {
  const waker = await openWaker(options.url, engineIntervals.claimFallback);
  if (!waker.ok) return waker;
  const worker = await register(options);
  if (!worker.ok) {
    await waker.value.close();
    return worker;
  }
  await adoptStranded(options);
  const lastSuccess = succeededAt(Date.now());
  const retention = { ...retentionBounds, read: options.retention, signal: options.signal };
  const passes = { ...options, lastSuccess };
  const drains = { batch: 20, maxBatches: 1, signal: options.signal, log: options.log };
  const redact = outwardRedactor(options.secrets);
  const outbox = outboxLane(options.deliver, options.release, redact);
  const owed = owedLane(keptFiled(options.owed, options.database), options.release, redact);
  const stopped = Promise.all([
    claimLoop(passes, worker.value, waker.value, new Set()),
    every('reap', engineIntervals.reap, passes, () =>
      reap(options.database, {
        release: options.release,
        limit: 50,
        random: Math.random,
        ...(options.runPage === undefined ? {} : { runPage: options.runPage }),
      }),
    ),
    adoptAgain(passes),
    every('wake', engineIntervals.wake, passes, () =>
      wakeDue(options.database, options.release, 50, options.runPage, options.workflows),
    ),
    every('outbox', engineIntervals.drain, passes, () => drain(options.database, outbox, drains)),
    every('owed', engineIntervals.drain, passes, () => drain(options.database, owed, drains)),
    every('daily', engineIntervals.daily, passes, () => daily(options.database)),
    pause(engineIntervals.retentionStart, options.signal).then(async () =>
      every('retention', engineIntervals.retention, passes, () =>
        purgeExpired(options.database, retention),
      ),
    ),
  ]).then(async () => {
    await waker.value.close();
    await markStopped(options, worker.value);
  });
  return ok({
    workerId: worker.value,
    lagging: () => laggingPasses(lastSuccess, Date.now()),
    stopped,
  });
}
