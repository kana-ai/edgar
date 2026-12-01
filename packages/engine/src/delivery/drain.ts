import {
  describeThrown,
  err,
  fromPromise,
  keyedCall,
  ok,
  problem,
  type CallFailure,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { backoffSeconds, deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { failureJson } from '../store/failure';
import { append } from '../store/guard';
import { newLeaseToken, tokenHash } from '../store/leases';
import type { EngineLog } from '../scheduler/holder';

/** The lease a sender holds on one claimed row. */
export interface DeliveryLease {
  readonly epoch: number;
  readonly tokenHash: Buffer;
}

/** What every claimed delivery row carries: its id, its run, the attempts it spent with this one, and its lease. */
export interface LeasedRow {
  readonly id: string;
  readonly runId: RunId | null;
  readonly attempts: number;
  readonly lease: DeliveryLease;
}

/** How a row settled: delivered, back in the queue, or dead after its attempts. */
export type Settlement = 'delivered' | 'retrying' | 'dead';

/** A dead row, for the journal of its run. */
export interface DeadRow {
  readonly lane: LaneName;
  readonly row: string;
  readonly runId: RunId | null;
  readonly failure: JsonValue;
  readonly release: string;
}

/** What a claim returned: rows to send, and rows whose attempts ran out while a lapsed sender held them. */
export interface Claimed<Row> {
  readonly rows: readonly Row[];
  readonly dead: readonly DeadRow[];
}

/** One delivery lane: its table, how to claim rows (spending an attempt each), send one (reporting what the send returned), and settle it under its lease. */
export interface DrainLane<Row extends LeasedRow, Sent = void> {
  readonly name: 'outbox' | 'owed_writes';
  readonly release: string;
  claim(open: DatabaseTransaction, limit: number, tokenHash: Buffer): Promise<Claimed<Row>>;
  send(row: Row, signal: AbortSignal): Promise<Result<Sent, CallFailure>>;
  settle(
    open: DatabaseTransaction,
    row: Row,
    outcome: Result<Sent, CallFailure>,
  ): Promise<Result<Settlement, Problem>>;
}

/** How one drain pass runs: its batch size, the most batches it takes, the signal that stops it, and what hears of a late answer. */
export interface DrainOptions {
  readonly batch: number;
  readonly maxBatches: number;
  readonly signal: AbortSignal;
  readonly log: EngineLog;
}

/** A lane's table. */
type LaneName = DrainLane<LeasedRow>['name'];

/** How long a sender holds a row before another sender may take it; each send renews it first. */
const deliveryLeaseSeconds = 30;

/** The longest one send may take, well inside the lease it renewed just before. */
const deliverySendSeconds = 20;

/** How long a send in flight may still take once its drain stops, well inside the hard stop of the process that runs it. */
const stoppingSendMilliseconds = 5000;

/** How much of what a sender threw its row's failure keeps, so a long message cannot fill the row. */
const thrownLimit = 200;

/** The failure a row reports when its sender ran out of time or attempts with no answer. */
export const noAnswer: CallFailure = {
  kind: 'unavailable',
  retry: 'temporary',
  progress: 'sent_without_answer',
};

/**
 * The expiry of a delivery lease taken now.
 * @returns The SQL for the lease's end.
 */
export function deliveryLeaseEnd(): RawBuilder<Date> {
  return sql<Date>`now() + make_interval(secs => ${deliveryLeaseSeconds})`;
}

/**
 * How a send settles: delivered, retried while attempts are left after a temporary failure or a lost answer (which may have landed, so the next send reads it back first), or dead. An unreadable answer is retried only when the call did not call it permanent, since every vendor's fallback for a refusal no mapping row knows is a permanent unreadable answer.
 * @param outcome What the send returned.
 * @param attempts The attempts spent, this one included.
 * @param maxAttempts The attempts the row may spend.
 * @returns The settlement.
 */
export function settlementOf(
  outcome: Result<unknown, CallFailure>,
  attempts: number,
  maxAttempts: number,
): Settlement {
  if (outcome.ok) return 'delivered';
  const { progress, retry } = outcome.error;
  const lost =
    progress === 'sent_without_answer' || (progress === 'bad_answer' && retry !== 'permanent');
  return attempts < maxAttempts && (retry === 'temporary' || lost) ? 'retrying' : 'dead';
}

/** The longest wait a vendor's Retry-After sets on a retry; a longer one is cut to this. */
const longestVendorWaitSeconds = 3600;

/**
 * How long a row waits before its next send: the usual backoff, or the wait the vendor asked for when that is longer, at most an hour.
 * @param outcome What the send returned.
 * @param attempts The attempts spent, this one included.
 * @param random Picks the backoff's jitter, from 0 to 1.
 * @param now The time now, in milliseconds since the epoch.
 * @returns The seconds to wait.
 */
export function retryDelaySeconds(
  outcome: Result<unknown, CallFailure>,
  attempts: number,
  random: () => number,
  now: number,
): number {
  const backoff = backoffSeconds(attempts, deliveryRetryPolicy, random);
  const at = outcome.ok ? undefined : outcome.error.retryAt;
  if (at === undefined) return backoff;
  const asked = Math.ceil((at.getTime() - now) / 1000);
  return Math.max(backoff, Math.min(asked, longestVendorWaitSeconds));
}

/**
 * Refuses a settle whose fenced update matched no row.
 * @param updated How many rows the fenced update changed.
 * @param settlement How the row settled.
 * @param lane The lane.
 * @param row The row id.
 * @returns The settlement, or error_delivery_lease_lost.
 */
export function finishSettle(
  updated: bigint,
  settlement: Settlement,
  lane: DrainLane<LeasedRow>['name'],
  row: string,
): Result<Settlement, Problem> {
  return updated === 0n
    ? err(problem(errors, 'error_delivery_lease_lost', { lane, row }))
    : ok(settlement);
}

/**
 * Appends delivery_dead on the run a dead row belongs to, in its own transaction after the row's, so the run lock is never taken after a delivery row.
 * @param database The typed database.
 * @param dead The lane, the row, its run and its last failure.
 * @returns Nothing, or the failure when the run is gone or the database failed.
 */
async function journalDead(
  database: Database,
  dead: DeadRow,
): Promise<Result<void, Problem | DatabaseFailure>> {
  if (dead.runId === null) return ok(undefined);
  const runId = dead.runId;
  return transaction(database, async (open) => {
    const journaled = await append(open, {
      runId,
      actor: { kind: 'engine', id: dead.lane },
      release: dead.release,
      event: {
        type: 'delivery_dead',
        data: { lane: dead.lane, row: dead.row, failure: dead.failure },
      },
    });
    return journaled.ok ? ok(undefined) : journaled;
  });
}

/**
 * The fence every per-row update of a sender carries.
 * @param row The claimed row.
 * @returns The SQL condition.
 */
function fenced(row: LeasedRow): RawBuilder<boolean> {
  return sql<boolean>`id = ${row.id} AND status = 'sending' AND lease_epoch = ${row.lease.epoch} AND lease_token_hash = ${row.lease.tokenHash}`;
}

/**
 * Renews one row's lease right before its send; an owed write is marked possibly sent at the same time.
 * @param database The typed database.
 * @param lane The lane's table.
 * @param row The claimed row.
 * @returns Whether this sender still holds the row, or the database failure.
 */
async function touch(
  database: Database,
  lane: LaneName,
  row: LeasedRow,
): Promise<Result<boolean, DatabaseFailure>> {
  const sent = lane === 'owed_writes' ? sql`, possibly_sent = true` : sql``;
  return transaction(database, async (open) => {
    const touched =
      await sql`UPDATE ${sql.table(lane)} SET lease_expires_at = ${deliveryLeaseEnd()}${sent} WHERE ${fenced(row)}`.execute(
        open,
      );
    return ok(touched.numAffectedRows === 1n);
  });
}

/**
 * Hands back claimed rows a stopping sender never sent, giving back the attempt their claim spent.
 * @param database The typed database.
 * @param lane The lane's table.
 * @param rows The unsent rows.
 * @returns Nothing, or the database failure.
 */
async function unclaim(
  database: Database,
  lane: LaneName,
  rows: readonly LeasedRow[],
): Promise<Result<void, DatabaseFailure>> {
  const waiting = lane === 'outbox' ? 'pending' : 'owed';
  return transaction(database, async (open) => {
    for (const row of rows) {
      await sql`UPDATE ${sql.table(lane)} SET status = ${waiting}, attempts = attempts - 1, lease_token_hash = NULL, lease_expires_at = NULL WHERE ${fenced(row)}`.execute(
        open,
      );
    }
    return ok(undefined);
  });
}

/**
 * The failure of a row whose sender threw instead of returning a result: permanent, since the throw is a defect of the sender, and kept to its row so the drain and its other rows go on; the send may have landed, so a resend reads it back first.
 * @param lane The lane.
 * @param row The row id.
 * @param thrown What the sender threw.
 * @returns The failure, with its code and message.
 */
function threwFailure(lane: LaneName, row: string, thrown: unknown): CallFailure & Problem {
  const reason = describeThrown(thrown).slice(0, thrownLimit);
  return {
    ...problem(errors, 'error_delivery_threw', { lane, row, reason }),
    retry: 'permanent',
    progress: 'bad_answer',
  };
}

/**
 * Sends one row, turning a throw of its sender into that row's failure.
 * @param lane The lane.
 * @param row The claimed row.
 * @param signal Stops the send.
 * @returns The send's outcome, or its throw as error_delivery_threw.
 */
async function contained<Row extends LeasedRow, Sent>(
  lane: DrainLane<Row, Sent>,
  row: Row,
  signal: AbortSignal,
): Promise<Result<Sent, CallFailure>> {
  const sent = await fromPromise(
    () => lane.send(row, signal),
    (thrown) => threwFailure(lane.name, row.id, thrown),
  );
  return sent.ok ? sent.value : sent;
}

/**
 * Sends one row under a limit inside its lease, after any earlier send of the row that outlived its own limit has settled; once the drain stops, the send gets a short grace to finish, since aborting it at once would spend the attempt for nothing, and is aborted after it, so the process exits inside its hard stop. An answer that comes after the limit is logged by its row and never applied.
 * @param lane The lane.
 * @param row The claimed row.
 * @param stop The drain's stop signal.
 * @param log Hears of a late answer.
 * @returns The send's outcome, or a no-answer failure past the limit or the grace.
 */
async function bounded<Row extends LeasedRow, Sent>(
  lane: DrainLane<Row, Sent>,
  row: Row,
  stop: AbortSignal,
  log: EngineLog,
): Promise<Result<Sent, CallFailure>> {
  const grace = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopping = (): void => {
    timer = setTimeout(() => grace.abort(), stoppingSendMilliseconds);
  };
  if (stop.aborted) stopping();
  else stop.addEventListener('abort', stopping, { once: true });
  const limited = AbortSignal.any([AbortSignal.timeout(deliverySendSeconds * 1000), grace.signal]);
  const outcome = await keyedCall(
    `${lane.name}:${row.id}`,
    limited,
    () => contained(lane, row, limited),
    {
      outcome: err(noAnswer),
      late: () => log('warn', 'late answer dropped', { lane: lane.name, row: row.id }),
      busy: () => log('warn', 'earlier call still unsettled', { lane: lane.name, row: row.id }),
      afterEarlier: true,
    },
  );
  stop.removeEventListener('abort', stopping);
  clearTimeout(timer);
  return outcome;
}

/**
 * Sends and settles one claimed row: renews its lease, sends outside any transaction, settles under the lease, and journals a dead row.
 * @param database The typed database.
 * @param lane The lane.
 * @param row The claimed row.
 * @param options The drain's stop signal, and what hears of a late answer.
 * @returns How it settled, undefined when another sender took it, or the database failure.
 */
async function deliver<Row extends LeasedRow, Sent>(
  database: Database,
  lane: DrainLane<Row, Sent>,
  row: Row,
  options: DrainOptions,
): Promise<Result<Settlement | undefined, DatabaseFailure>> {
  const held = await touch(database, lane.name, row);
  if (!held.ok || !held.value) return held.ok ? ok(undefined) : held;
  const outcome = await bounded(lane, row, options.signal, options.log);
  const settled = await transaction(database, (open) => lane.settle(open, row, outcome));
  if (!settled.ok) return 'retry' in settled.error ? err(settled.error) : ok(undefined);
  if (settled.value !== 'dead') return settled;
  const dead = await journalDead(database, {
    lane: lane.name,
    row: row.id,
    runId: row.runId,
    failure: outcome.ok ? null : failureJson(outcome.error),
    release: lane.release,
  });
  return !dead.ok && 'retry' in dead.error ? err(dead.error) : settled;
}

/**
 * Drains a lane: claims a batch, then renews, sends and settles each row in turn until a batch is empty; a stop hands unsent rows back.
 * @param database The typed database.
 * @param lane The lane.
 * @param options The batch size, the most batches one pass takes, the signal that stops it, and what hears of a late answer.
 * @returns How many rows were delivered and how many went dead, or the database failure that stopped the pass.
 */
export async function drain<Row extends LeasedRow, Sent>(
  database: Database,
  lane: DrainLane<Row, Sent>,
  options: DrainOptions,
): Promise<Result<{ readonly sent: number; readonly dead: number }, DatabaseFailure>> {
  const tally = { sent: 0, dead: 0 };
  for (let batch = 0; batch < options.maxBatches && !options.signal.aborted; batch += 1) {
    const hash = tokenHash(newLeaseToken());
    const claimed = await transaction(database, async (open) =>
      ok(await lane.claim(open, options.batch, hash)),
    );
    if (!claimed.ok) return claimed;
    for (const dead of claimed.value.dead) {
      const journaled = await journalDead(database, dead);
      if (!journaled.ok && 'retry' in journaled.error) return err(journaled.error);
    }
    tally.dead += claimed.value.dead.length;
    if (claimed.value.rows.length === 0) break;
    for (const [index, row] of claimed.value.rows.entries()) {
      if (options.signal.aborted)
        return unclaim(database, lane.name, claimed.value.rows.slice(index)).then((released) =>
          released.ok ? ok(tally) : released,
        );
      const settled = await deliver(database, lane, row, options);
      if (!settled.ok) return settled;
      tally.sent += settled.value === 'delivered' ? 1 : 0;
      tally.dead += settled.value === 'dead' ? 1 : 0;
    }
  }
  return ok(tally);
}
