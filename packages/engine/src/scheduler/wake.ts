import {
  epoch,
  err,
  fromPromise,
  ok,
  problem,
  runId,
  stepId,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import {
  mapDatabaseFailure,
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type DatabaseURL,
} from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import pg from 'pg';
import { tellEnded } from '../delivery/endings';
import type { RunPage } from '../delivery/notify';
import { errors } from '../error';
import type { Workflow } from '../steps/define';
import { commit, failureJson, type Actor } from '../store/guard';

/** A run's deadline window in seconds: the one a person's answer granted before, or its first one, rounded since the deadline comes from edgard's clock and the creation time from the database's. */
const deadlineWindow = sql<number>`coalesce(deadline_seconds, greatest(1, round(extract(epoch from deadline_at - created_at)))::integer)`;

/** What a person's answer, or a person wait that closes at its limit, sets on the run it wakes: a full deadline window from now, kept for the next answer. */
export const rearmed = {
  deadline_seconds: deadlineWindow,
  deadline_at: sql<Date>`now() + make_interval(secs => ${deadlineWindow})`,
};

/**
 * What a rate-limit wait, and a time wait, sets on its run: the deadline moved by the wait, with the window it had kept, so a later answer grants no more than before and waiting never spends the run's working time.
 * @param seconds The wait, or an expression of it.
 * @returns The columns to set.
 */
export function moved(seconds: number | RawBuilder<number>) {
  return {
    deadline_seconds: deadlineWindow,
    deadline_at: sql<Date>`deadline_at + make_interval(secs => ${seconds})`,
  };
}

/** What a wait that ends sets on its run besides the deadline window: nothing to wait on, and ready at once. */
export const unwaited = {
  waiting_on: null,
  wait_signal: null,
  wake_at: null,
  ready_at: sql<Date>`now()`,
};

/** The channel a queued run, a kept signal or a cancel request is announced on. */
export const wakeChannel = 'edgar_wake';

/** Wakes the loop at once on a notification or a local wake, or after the fallback delay when a notification was dropped. */
export interface Waker {
  next(signal: AbortSignal): Promise<void>;
  wake(): void;
  close(): Promise<void>;
}

/** The listening connection of the moment, the reconnect in flight, and the stop that ends both. */
interface Listening {
  client: pg.Client;
  reconnecting: Promise<void>;
  readonly closing: AbortController;
}

interface WakeState {
  pending: boolean;
  readonly waiters: Set<() => void>;
}

/** What one wake pass did. */
export interface WakeTally {
  readonly woken: number;
  readonly timedOut: number;
}

/**
 * Resolves after a time, or at once when the signal aborts.
 * @param milliseconds How long to wait.
 * @param signal Ends the wait early.
 * @returns Once the time passed or the signal aborted.
 */
export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Announces new work to every listening loop when the transaction commits.
 * @param transaction The transaction that queued the work.
 * @returns Once the notification is queued.
 */
export async function notifyWake(transaction: DatabaseTransaction): Promise<void> {
  await sql`SELECT pg_notify(${wakeChannel}, '')`.execute(transaction);
}

/**
 * Classifies a failure of the listening connection; an unmapped one is a bug.
 * @param thrown What the driver threw.
 * @returns The database failure.
 */
function connectFailure(thrown: unknown): DatabaseFailure {
  const failure = mapDatabaseFailure(thrown, 'connect');
  if (failure === undefined)
    throw new Error('the wake connection failed in an unmapped way', { cause: thrown });
  return failure;
}

/**
 * Waits for the next notification, the fallback delay, or the signal, whichever comes first.
 * @param state The pending flag and the current waiters.
 * @param fallbackMilliseconds The fallback delay.
 * @param signal The loop's signal.
 * @returns Once woken.
 */
function waitForWake(
  state: WakeState,
  fallbackMilliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (state.pending || signal.aborted) {
    state.pending = false;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      state.waiters.delete(done);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, fallbackMilliseconds);
    state.waiters.add(done);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Connects and listens on the wake channel.
 * @param url The database URL.
 * @param wakeAll Called on each notification and on a connection error.
 * @returns The listening client, or the failure to connect.
 */
async function listen(
  url: DatabaseURL,
  wakeAll: () => void,
): Promise<Result<pg.Client, DatabaseFailure>> {
  const client = new pg.Client({ connectionString: url });
  client.on('notification', wakeAll);
  client.on('error', wakeAll);
  const connected = await fromPromise(async () => {
    await client.connect();
    await client.query(`LISTEN ${wakeChannel}`);
  }, connectFailure);
  if (connected.ok) return ok(client);
  await client.end();
  return connected;
}

/**
 * Reconnects whenever the listening connection ends, until the waker closes.
 * @param url The database URL.
 * @param listening The current connection and the stop.
 * @param wakeAll Wakes every waiting loop.
 * @param retryMilliseconds How long to wait between failed reconnects.
 * @returns Nothing.
 */
function watch(
  url: DatabaseURL,
  listening: Listening,
  wakeAll: () => void,
  retryMilliseconds: number,
): void {
  listening.client.once('end', () => {
    wakeAll();
    if (!listening.closing.signal.aborted)
      listening.reconnecting = reconnect(url, listening, wakeAll, retryMilliseconds);
  });
}

/**
 * Opens a new listening connection, trying again after each failure, then wakes every loop for the notifications it missed.
 * @param url The database URL.
 * @param listening The current connection and the stop.
 * @param wakeAll Wakes every waiting loop.
 * @param retryMilliseconds How long to wait between failed reconnects.
 * @returns Once listening again or closed.
 */
async function reconnect(
  url: DatabaseURL,
  listening: Listening,
  wakeAll: () => void,
  retryMilliseconds: number,
): Promise<void> {
  while (!listening.closing.signal.aborted) {
    const client = await listen(url, wakeAll);
    if (client.ok) {
      listening.client = client.value;
      watch(url, listening, wakeAll, retryMilliseconds);
      wakeAll();
      return;
    }
    await pause(retryMilliseconds, listening.closing.signal);
  }
}

/**
 * Opens the one listening connection, and opens it again whenever it is lost; meanwhile the timer is the only wake-up.
 * @param url The database URL.
 * @param fallbackMilliseconds How long `next` waits without a notification, and between failed reconnects.
 * @returns The waker, or the failure to connect.
 */
export async function openWaker(
  url: DatabaseURL,
  fallbackMilliseconds: number,
): Promise<Result<Waker, DatabaseFailure>> {
  const state: WakeState = { pending: false, waiters: new Set() };
  const wakeAll = (): void => {
    state.pending = state.waiters.size === 0;
    for (const wake of state.waiters) wake();
  };
  const client = await listen(url, wakeAll);
  if (!client.ok) return client;
  const listening: Listening = {
    client: client.value,
    reconnecting: Promise.resolve(),
    closing: new AbortController(),
  };
  watch(url, listening, wakeAll, fallbackMilliseconds);
  return ok({
    next: (signal) => waitForWake(state, fallbackMilliseconds, signal),
    wake: wakeAll,
    close: async () => {
      listening.closing.abort();
      await listening.reconnecting;
      await listening.client.end();
    },
  });
}

/**
 * The step a waiting run waits in, if it has one.
 * @param open The run's transaction.
 * @param id The run.
 * @returns The waiting step's id and name, or undefined.
 */
async function waitingStep(
  open: DatabaseTransaction,
  id: RunId,
): Promise<{ readonly id: StepId; readonly name: string } | undefined> {
  const step = await open
    .selectFrom('steps')
    .select(['id', 'name'])
    .where('run_id', '=', id)
    .where('status', '=', 'waiting')
    .executeTakeFirst();
  return step === undefined ? undefined : { id: stepId.parse(step.id), name: step.name };
}

/**
 * Tells whether a run waits in a person wait that closes at its limit, by its workflow's definition this release runs.
 * @param workflows The workflows this release runs.
 * @param workflow The run's workflow.
 * @param step The step it waits in, if any.
 * @returns True when the wait closes with no answer rather than failing the run.
 */
function closes(
  workflows: readonly Workflow[],
  workflow: string,
  step: string | undefined,
): boolean {
  const steps = workflows.find((each) => each.name === workflow)?.steps ?? [];
  const definition = steps.find((each) => each.name === step);
  return definition?.kind === 'wait' && definition.on === 'person' && definition.closes === true;
}

/** What a time wait that ends sets on its run: the deadline moved on by however late the wake came, since entering the wait moved it by the wait itself, so the run keeps exactly the working time it had left. */
const late = moved(sql<number>`greatest(0, extract(epoch from now() - wake_at))`);

/**
 * Sends a due waiting run back to the queue with its waiting step done and no output, so the step after it goes on; a person wait that closed also gets its deadline window again, as an answer would give it, and a time wait keeps the working time it had left.
 * @param open The run's own transaction.
 * @param woken The run, who wakes it, the release writing, its waiting step and what it waited on.
 * @returns That it was woken, or a refusal that rolls back.
 */
async function wokenUp(
  open: DatabaseTransaction,
  woken: {
    readonly id: RunId;
    readonly actor: Actor;
    readonly release: string;
    readonly step: StepId | undefined;
    readonly wait: 'person' | 'signal' | 'time';
  },
): Promise<Result<'woken', Problem>> {
  const { step, wait } = woken;
  const moved = await commit(open, {
    runId: woken.id,
    actor: woken.actor,
    release: woken.release,
    run: {
      from: 'waiting',
      to: 'pending',
      set: { ...unwaited, ...(wait === 'person' ? rearmed : {}), ...(wait === 'time' ? late : {}) },
    },
    ...(step === undefined ? {} : { step: { id: step, from: 'waiting', to: 'succeeded' } }),
    event: { type: 'run_woken', data: { wait } },
  });
  return moved.ok ? ok('woken') : moved;
}

/**
 * Wakes one due waiting run: a time wait, and a person wait that closes at its limit, go back to the queue with their step done, any other person or signal wait fails.
 * @param open The run's own transaction.
 * @param id The run.
 * @param release The release writing.
 * @param page Links the run to its page, for the comment of a wait that ran out.
 * @param workflows The workflows this release runs, which say whether a person wait closes.
 * @returns Whether it was woken or timed out, or a refusal that rolls back.
 */
async function wakeOne(
  open: DatabaseTransaction,
  id: RunId,
  release: string,
  page: RunPage | undefined,
  workflows: readonly Workflow[],
): Promise<Result<'woken' | 'timed_out' | 'skipped', Problem>> {
  const run = await open
    .selectFrom('runs')
    .select(['epoch', 'waiting_on', 'workflow'])
    .where('id', '=', id)
    .where('status', '=', 'waiting')
    .where('wake_at', '<=', sql<Date>`now()`)
    .forUpdate()
    .skipLocked()
    .executeTakeFirst();
  if (run === undefined || run.waiting_on === null) return ok('skipped');
  const actor = { kind: 'engine', id: 'waker', epoch: epoch.parse(run.epoch) } as const;
  const step = await waitingStep(open, id);
  const stepIdOf = step?.id;
  const wait = run.waiting_on;
  if (wait === 'time' || closes(workflows, run.workflow, step?.name))
    return wokenUp(open, { id, actor, release, step: stepIdOf, wait });
  const failure = failureJson(problem(errors, 'error_wait_timed_out', { wait: run.waiting_on }));
  const failed = await commit(open, {
    runId: id,
    actor,
    release,
    run: { from: 'waiting', to: 'failed', set: { waiting_on: null, wait_signal: null, failure } },
    ...(stepIdOf === undefined
      ? {}
      : { step: { id: stepIdOf, from: 'waiting', to: 'failed', set: { failure } } }),
    event: { type: 'run_failed', data: failure },
  });
  if (!failed.ok) return failed;
  await tellEnded(open, id, 'unanswered', page);
  return ok('timed_out');
}

/**
 * One wake pass over waits that came due, each run in its own transaction.
 * @param database The typed database.
 * @param release The release writing.
 * @param limit How many due runs one pass takes.
 * @param page Links a run to its page, for the comment of a wait that ran out.
 * @param workflows The workflows this release runs, which say whether a person wait closes at its limit; none fails every person wait past its limit.
 * @returns How many runs were woken and how many timed out, or the database failure that stopped the pass.
 */
export async function wakeDue(
  database: Database,
  release: string,
  limit: number,
  page?: RunPage,
  workflows: readonly Workflow[] = [],
): Promise<Result<WakeTally, DatabaseFailure>> {
  const due = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select('id')
      .where('status', '=', 'waiting')
      .where('wake_at', '<=', sql<Date>`now()`)
      .orderBy('wake_at')
      .limit(limit)
      .execute(),
  );
  if (!due.ok) return due;
  const tally = { woken: 0, timedOut: 0 };
  for (const row of due.value) {
    const outcome = await transaction(database, (open) =>
      wakeOne(open, runId.parse(row.id), release, page, workflows),
    );
    if (!outcome.ok && 'retry' in outcome.error) return err(outcome.error);
    tally.woken += outcome.ok && outcome.value === 'woken' ? 1 : 0;
    tally.timedOut += outcome.ok && outcome.value === 'timed_out' ? 1 : 0;
  }
  return ok(tally);
}
