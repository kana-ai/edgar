import {
  err,
  fromPromise,
  keyedCall,
  ok,
  type CallFailure,
  type CallKey,
  type Problem,
  type Progress,
  problem,
  type Result,
} from '@edgar/core';
import { jsonb, transaction, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { backoffSeconds } from '../budget/budget';
import { errors } from '../error';
import { decide, interruption, isCancelled, type Decision } from '../machine/decide';
import type { Recovery } from '../machine/recover';
import { tellEnded } from '../delivery/endings';
import { commit, failureJson, type FailureFacts } from '../store/guard';
import { callCapSeconds, callMarginSeconds, leaseLost } from '../store/leases';
import type { RemoteStep } from './define';
import {
  backOff,
  requeuesOf,
  cancelHeld,
  commitBase,
  failStep,
  leave,
  outputJson,
  threwFailure,
  type Execution,
  type StepOutcome,
  type StepRow,
} from './settle';

type Remote = RemoteStep<unknown, unknown>;

/**
 * The failure of a call that gave no answer within its limit: a temporary one, since the call may have landed, with a code and a reason a person reads.
 * @param target The outside object the call works on.
 * @param milliseconds The limit the call ran under.
 * @returns The failure.
 */
function timedOut(target: string, milliseconds: number): Problem & CallFailure {
  const seconds = String(Math.ceil(milliseconds / 1000));
  const found = problem(errors, 'error_step_call_timed_out', { target, seconds });
  return { ...found, retry: 'temporary', progress: 'sent_without_answer' };
}

/**
 * Runs a step's own call or lookup, turning a throw into that step's failure, so a defect in one step fails its run and not the worker.
 * @param step The step's name.
 * @param progress How far a throw means the call got.
 * @param run The call or lookup.
 * @returns Its outcome, or its throw as error_step_threw.
 */
async function contained<T>(
  step: string,
  progress: Progress,
  run: () => Promise<Result<T, CallFailure>>,
): Promise<Result<T, CallFailure>> {
  const ran = await fromPromise(run, (thrown) => threwFailure(step, thrown, progress));
  return ran.ok ? ran.value : ran;
}

/**
 * Makes one call of a remote step under the run's signal and the step's limit, with a throw kept to the step.
 * @param execution The execution.
 * @param definition The step definition.
 * @param input The parsed input.
 * @param key The call key.
 * @returns The call's outcome, or undefined when the lease is too close to its end to start.
 */
function callOnce(
  execution: Execution,
  definition: Remote,
  input: unknown,
  key: CallKey,
): Promise<Result<unknown, CallFailure> | undefined> {
  const call = {
    step: definition.name,
    target: definition.target(input),
    key,
    runSeconds: runSecondsOf(definition),
    afterEarlier: definition.delivery === 'lookup',
  };
  return bounded(execution, call, (signal) =>
    contained(definition.name, 'sent_without_answer', () =>
      definition.call({ runId: execution.fence.runId, step: definition.name }, input, key, signal),
    ),
  );
}

/**
 * How long one remote call may run. A short call stays well inside the lease. A step that declares a longer limit runs under the run's lease, which the holder renews and whose loss aborts the run's signal, up to that limit: an idempotent step runs again safely after a lost lease, and a lookup step's target refuses a second effect.
 * @param remainingMilliseconds The lease left, less the margin.
 * @param runSeconds The step's own limit, if it declares one.
 * @returns The limit in milliseconds.
 */
export function callLimit(remainingMilliseconds: number, runSeconds: number | undefined): number {
  return runSeconds === undefined
    ? Math.min(callCapSeconds * 1000, remainingMilliseconds)
    : runSeconds * 1000;
}

/**
 * The limit a remote step declares for one call: an idempotent step runs again safely, and a lookup step's target refuses a second effect.
 * @param definition The step.
 * @returns Its limit in seconds, or undefined for a short call.
 */
function runSecondsOf(definition: Remote): number | undefined {
  return definition.runSeconds;
}

/** The step a call or lookup belongs to, the outside object it works on, its call key, the limit it declares, if any, and whether it waits for an earlier call under its key that outlived its limit; an idempotent step sends again at once, which its key makes safe. */
interface BoundedCall {
  readonly step: string;
  readonly target: string;
  readonly key: CallKey;
  readonly runSeconds: number | undefined;
  readonly afterEarlier: boolean;
}

/**
 * Runs a call or a lookup under the run's signal and its limit, for a lookup step only after any earlier call under the same key that outlived its own limit has settled; never starts one once the lease is nearly out. An answer that comes after the limit is logged by its key and never applied.
 * @param execution The execution.
 * @param call The step, its call key, its own limit, and whether it waits for an earlier call.
 * @param run The call, given the signal it must honour.
 * @returns Its outcome, a no-answer failure past the limit, or undefined when the lease is too close to its end to start.
 */
async function bounded<T>(
  execution: Execution,
  call: BoundedCall,
  run: (signal: AbortSignal) => Promise<Result<T, CallFailure>>,
): Promise<Result<T, CallFailure> | undefined> {
  const remaining = execution.leaseUntil() - callMarginSeconds * 1000 - Date.now();
  if (remaining <= 0) return undefined;
  const limit = callLimit(remaining, call.runSeconds);
  const signal = AbortSignal.any([execution.signal, AbortSignal.timeout(limit)]);
  const fields = { run: execution.fence.runId, step: call.step, key: call.key };
  return keyedCall(call.key, signal, () => run(signal), {
    outcome: err(timedOut(call.target, limit)),
    late: () => execution.log('warn', 'late answer dropped', fields),
    busy: () => execution.log('warn', 'earlier call still unsettled', fields),
    afterEarlier: call.afterEarlier,
  });
}

/**
 * Runs a remote step: the intent commit, the bounded call outside any transaction, then the outcome commit that `decide` chose.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row.
 * @param recovery What recovery chose for the row.
 * @returns Where the step and run ended up, or a refusal.
 */
export async function runRemote(
  execution: Execution,
  definition: Remote,
  row: StepRow,
  recovery: Recovery,
): Promise<Result<StepOutcome, Problem>> {
  const key = row.callKey;
  if (key === null) throw new Error(`remote step ${definition.name} has no call key`);
  if (recovery === 'lookup')
    return resolveUnknown(execution, definition, row, key, row.status === 'running');
  const input = definition.input.safeParse(row.input);
  if (!input.success) {
    return transaction(execution.database, (open) =>
      failStep(
        open,
        execution,
        { id: row.id, from: row.status === 'pending' ? 'pending' : 'running' },
        { code: 'error_step_input_invalid', kind: 'invalid' },
      ),
    );
  }
  if (isCancelled(execution.signal))
    return transaction(execution.database, (open) => cancelHeld(open, execution));
  const attempt = recovery === 'run' ? row.attempt + 1 : row.attempt;
  if (recovery === 'run') {
    const intent = await transaction(execution.database, (open) =>
      commit(open, {
        ...commitBase(execution),
        run: { from: 'running' },
        step: {
          id: row.id,
          from: 'pending',
          to: 'running',
          set: { attempt, possibly_sent: true, started_at: sql<Date>`now()` },
        },
        event: { type: 'step_intent', data: { callKey: key, attempt } },
        unlessCancelled: true,
      }),
    );
    if (!intent.ok) return intent;
  }
  const outcome = await callOnce(execution, definition, input.data, key);
  if (outcome === undefined) return err(leaseLost(execution.fence));
  return settleCall(execution, definition, { ...row, attempt }, key, outcome);
}

/**
 * Commits what `decide` chose for a call's outcome, deciding in the outcome transaction since an outage's backoff reads the step's earlier requeues; a send that never left first clears `possibly_sent`, and a holder whose lease went writes nothing.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row at its current attempt.
 * @param key The call key.
 * @param outcome The call's value or failure.
 * @returns Where the step and run ended up, or a refusal.
 */
async function settleCall(
  execution: Execution,
  definition: Remote,
  row: StepRow,
  key: CallKey,
  outcome: Result<unknown, CallFailure>,
): Promise<Result<StepOutcome, Problem>> {
  if (interruption(execution.signal) === 'hand_back') return err(leaseLost(execution.fence));
  const settled = await transaction(execution.database, async (open) => {
    const requeues = outcome.ok
      ? { outages: 0, rateLimits: 0, outageWaited: 0, outageSince: null, outageTries: 0 }
      : await requeuesOf(open, execution.fence.runId, row.id);
    const decision = decide(
      {
        delivery: definition.delivery,
        attempt: row.attempt,
        requeues: requeues.outages,
        outageWaited: requeues.outageWaited,
        outageSince: requeues.outageSince,
        outageTries: null,
        rateLimited: requeues.rateLimits,
        retry: definition.retry,
        deadline: execution.deadline,
      },
      outcome,
      { signal: execution.signal, now: new Date(), random: execution.random },
    );
    if (!outcome.ok && outcome.error.progress === 'not_sent') {
      const unsent = await commit(open, {
        ...commitBase(execution),
        run: { from: 'running' },
        event: { type: 'step_unsent', data: { attempt: row.attempt } },
      });
      if (!unsent.ok) return unsent;
      await open
        .updateTable('steps')
        .set({ possibly_sent: false })
        .where('id', '=', row.id)
        .execute();
    }
    const applied = await apply(open, execution, definition, row, decision);
    return applied.ok ? ok({ outcome: applied.value, lookup: decision.do === 'lookup' }) : applied;
  });
  if (!settled.ok) return settled;
  if (!settled.value.lookup) return ok(settled.value.outcome);
  return resolveUnknown(execution, definition, { ...row, status: 'unknown' }, key, false);
}

/**
 * Applies one decision to the step and its run.
 * @param open The outcome transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, running.
 * @param decision What `decide` chose.
 * @returns Where the step and run ended up, or a refusal.
 */
async function apply(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
  decision: Decision<unknown>,
): Promise<Result<StepOutcome, Problem>> {
  switch (decision.do) {
    case 'cancel':
      return cancelHeld(open, execution);
    case 'succeed':
      return succeed(
        open,
        execution,
        definition,
        row,
        'running',
        decision.output,
        'step_succeeded',
      );
    case 'retry':
    case 'requeue':
      return backOff(open, execution, row, decision);
    case 'lookup': {
      const unknown = await commit(open, {
        ...commitBase(execution),
        run: { from: 'running' },
        step: { id: row.id, from: 'running', to: 'unknown' },
        event: { type: 'step_unknown', data: unknownData(row, decision.failure) },
      });
      return unknown.ok ? ok({ step: 'unknown', run: 'running' }) : unknown;
    }
    case 'fail':
      return failStep(open, execution, { id: row.id, from: 'running' }, decision.failure);
    default:
      decision satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Records a step's output after its schema and JSON check.
 * @param open The transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row.
 * @param from The step's current state.
 * @param output What the call or lookup returned.
 * @param type The journal event.
 * @returns The succeeded outcome, or the failure when the output is invalid.
 */
async function succeed(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
  from: 'running' | 'unknown',
  output: unknown,
  type: 'step_succeeded' | 'step_looked_up',
): Promise<Result<StepOutcome, Problem>> {
  const json = outputJson(definition.output, definition.name, output);
  if (!json.ok) return failStep(open, execution, { id: row.id, from }, json.error);
  const done = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running' },
    step: { id: row.id, from, to: 'succeeded', set: { output: jsonb(json.value) } },
    event: { type, data: type === 'step_looked_up' ? { found: true } : { attempt: row.attempt } },
  });
  return done.ok ? ok({ step: 'succeeded', run: 'running' }) : done;
}

/**
 * Resolves a step whose effect may have happened: a lookup step asks the target, an idempotent step sends again with the same key.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, running or unknown.
 * @param key The call key.
 * @param markUnknown Whether to journal step_unknown first, for a step a crash left running.
 * @returns Where the step and run ended up, or a refusal.
 */
async function resolveUnknown(
  execution: Execution,
  definition: Remote,
  row: StepRow,
  key: CallKey,
  markUnknown: boolean,
): Promise<Result<StepOutcome, Problem>> {
  if (markUnknown) {
    const marked = await transaction(execution.database, (open) =>
      apply(open, execution, definition, row, { do: 'lookup' }),
    );
    if (!marked.ok) return marked;
  }
  if (definition.delivery === 'idempotent') {
    const resent = await transaction(execution.database, (open) =>
      commit(open, {
        ...commitBase(execution),
        run: { from: 'running' },
        step: { id: row.id, from: 'unknown', to: 'running' },
        event: { type: 'step_started', data: {} },
        unlessCancelled: true,
      }),
    );
    return resent.ok
      ? runRemote(execution, definition, { ...row, status: 'running' }, 'rerun_same_key')
      : resent;
  }
  const target = targetOf(definition, row.input);
  const lookup = { step: definition.name, target, key, runSeconds: undefined, afterEarlier: true };
  const found = await bounded(execution, lookup, (signal) =>
    contained(definition.name, 'not_sent', () =>
      definition.lookup({ runId: execution.fence.runId, step: definition.name }, key, signal),
    ),
  );
  if (found === undefined) return err(leaseLost(execution.fence));
  if (interruption(execution.signal) === 'hand_back') return err(leaseLost(execution.fence));
  return transaction(execution.database, (open) =>
    settleLookup(open, execution, definition, row, found),
  );
}

/**
 * Commits what a lookup found: the effect, its absence, or a failure that requeues or parks the run.
 * @param open The transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, unknown.
 * @param found The lookup's answer.
 * @returns Where the step and run ended up, or a refusal.
 */
async function settleLookup(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
  found: Result<unknown, CallFailure>,
): Promise<Result<StepOutcome, Problem>> {
  if (isCancelled(execution.signal)) return cancelHeld(open, execution);
  if (found.ok && found.value !== 'absent')
    return succeed(open, execution, definition, row, 'unknown', found.value, 'step_looked_up');
  if (found.ok) return lookedAbsent(open, execution, definition, row);
  return lookupFailed(open, execution, definition, row, found.error);
}

/**
 * Sends a step whose effect did not happen back to pending, or fails it when it has no attempt left.
 * @param open The transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, unknown.
 * @returns Where the step and run ended up, or a refusal.
 */
async function lookedAbsent(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
): Promise<Result<StepOutcome, Problem>> {
  const spent = row.attempt >= definition.retry.attempts;
  const absent = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running' },
    ...(spent
      ? {}
      : { step: { id: row.id, from: 'unknown', to: 'pending', set: { possibly_sent: false } } }),
    event: { type: 'step_looked_up', data: { found: false } },
  });
  if (!absent.ok) return absent;
  if (!spent) return ok({ step: 'pending', run: 'running' });
  const last = await lastUnanswered(open, execution, definition, row);
  return failStep(open, execution, { id: row.id, from: 'unknown' }, last);
}

/** The failure a step_unknown event keeps of the call that left its effect unknown. */
const Unanswered = z.object({
  failure: z.object({
    code: z.string().startsWith('error_'),
    kind: z.string(),
    message: z.string(),
    fix: z.string().exactOptional(),
  }),
});

/**
 * The journal data of a step whose effect became unknown: its attempt, and the failure of the call behind it when a call failed, so a lookup that finds nothing on the last attempt fails with why.
 * @param row The step row.
 * @param failure The call's failure; none for a step a crash left running.
 * @returns The event data.
 */
function unknownData(row: StepRow, failure: CallFailure | undefined): JsonValue {
  return failure === undefined
    ? { attempt: row.attempt }
    : { attempt: row.attempt, failure: failureJson(failure) };
}

/**
 * The failure a lookup that found nothing on the last attempt ends with: the failure of the call that left the effect unknown, as its step_unknown event kept it, or that no answer came and nothing was done, for a call a crash cut.
 * @param open The transaction.
 * @param execution The execution, for its run.
 * @param definition The step definition.
 * @param row The step row, unknown.
 * @returns The failure facts, exhausted.
 */
async function lastUnanswered(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
): Promise<FailureFacts> {
  const event = await open
    .selectFrom('step_events')
    .select('data')
    .where('run_id', '=', execution.fence.runId)
    .where('step_id', '=', row.id)
    .where('type', '=', 'step_unknown')
    .orderBy('n', 'desc')
    .executeTakeFirst();
  const kept = Unanswered.safeParse(event?.data);
  const progress = 'sent_without_answer';
  if (kept.success) return { ...kept.data.failure, retry: 'exhausted', progress };
  const target = targetOf(definition, row.input);
  const found = problem(errors, 'error_step_unanswered', { target });
  return { ...found, retry: 'exhausted', progress };
}

/**
 * Names the outside object a step works on from its stored input, or the step itself when the input does not read.
 * @param definition The step definition.
 * @param input The stored input.
 * @returns The target.
 */
function targetOf(definition: Remote, input: unknown): string {
  const parsed = definition.input.safeParse(input);
  return parsed.success ? definition.target(parsed.data) : definition.name;
}

/**
 * Requeues a run after a temporary lookup failure with a backoff, or parks it for a person once the lookups are spent, the deadline is near, or the failure is permanent.
 * @param open The transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, unknown.
 * @param failure The lookup's failure.
 * @returns Where the step and run ended up, or a refusal.
 */
async function lookupFailed(
  open: DatabaseTransaction,
  execution: Execution,
  definition: Remote,
  row: StepRow,
  failure: CallFailure,
): Promise<Result<StepOutcome, Problem>> {
  const earlier = await open
    .selectFrom('step_events')
    .select(sql<number>`count(*)::int`.as('tries'))
    .where('run_id', '=', execution.fence.runId)
    .where('type', '=', 'run_requeued')
    .where(sql<string>`data->>'step'`, '=', row.id)
    .where(sql<string | null>`data->>'lookup'`, 'is not', null)
    .executeTakeFirstOrThrow();
  const afterSeconds = backoffSeconds(earlier.tries + 1, definition.retry, execution.random);
  const requeue =
    failure.retry === 'temporary' &&
    earlier.tries + 1 < definition.retry.attempts &&
    Date.now() + afterSeconds * 1000 < execution.deadline.getTime();
  const left = await leave(open, execution, {
    ...commitBase(execution),
    run: requeue
      ? {
          from: 'running',
          to: 'pending',
          set: { ready_at: sql<Date>`now() + make_interval(secs => ${afterSeconds})` },
        }
      : { from: 'running', to: 'parked', set: { park_reason: 'outcome_unknown' } },
    event: {
      type: requeue ? 'run_requeued' : 'run_parked',
      data: { step: row.id, lookup: failure.kind },
    },
    ...(requeue ? { unlessCancelled: true } : {}),
  });
  if (!left.ok) return left;
  if (!requeue) await tellEnded(open, execution.fence.runId, 'unknown', execution.runPage);
  return ok({ step: 'unknown', run: requeue ? 'pending' : 'parked' });
}
