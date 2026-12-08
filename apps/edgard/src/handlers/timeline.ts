import {
  type OutputOf,
  type TimelineStage,
  type TimelineState,
  type TimelineStep,
} from '@edgar/contracts';
import { err, ok, problem, type Result } from '@edgar/core';
import { commentSlot, stageLabel } from '@edgar/extension-workflows';
import {
  parseRow,
  read,
  stepRow,
  type Database,
  type DatabaseFailure,
  type owedWriteStatuses,
} from '@edgar/database';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { waitHeld, holdersText, noteOf, summaryOf } from './said';
import { cents, currentStep, secondsBetween } from './format';
import { seesCosts } from './projects';
import { findRun, type RunDependencies, type RunRecord, type StepStatus } from './record';

/** How far an owed write got, as the `owed_writes` table stores it. */
export type OwedWriteStatus = (typeof owedWriteStatuses)[number];

/** A parsed `steps` row. */
export type StepRecord = z.output<typeof stepRow>;

/** The tokens and cost of one model request a step made. */
export interface RequestUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cost_micro_usd: number;
}

/** One model request as the step detail reads it: its usage row, and the member whose stored key paid when one did. */
export interface RequestRow extends RequestUsage {
  readonly recorded_at: Date;
  readonly model: string;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  readonly complete: boolean;
  readonly payer_id: string | null;
  readonly payer_email: string | null;
}

type Request = NonNullable<OutputOf<'runsStep'>['requests']>[number];

type Row = z.output<typeof TimelineStep>;

type Span = NonNullable<Row['span']>;

/** The part of a step's output the detail panel reads: the end of each failed check's output a refused verify kept. */
const KeptOutputs = z.object({
  outputs: z.array(z.object({ check: z.string(), tail: z.string() })).min(1),
});

/**
 * The slot a run from before comments were kept per run owed its `opened` comment under.
 * shortcut: read beside the run's own slot so those runs still show whether the card was told; drop once no such run is open.
 */
const legacyOpenedSlot = 'comment:opened';

/** The tag of the `opened` step by how far its card comment got: only a written comment is told. */
const toldNotes = {
  owed: { text: 'Telling the card', tone: 'wait' },
  sending: { text: 'Telling the card', tone: 'wait' },
  settled: { text: 'Card told', tone: 'good' },
  failed: { text: 'Card not told', tone: 'bad' },
} as const satisfies Record<OwedWriteStatus, NonNullable<Row['tag']>>;

/** The display state of each step state; an outcome nobody knows yet waits. */
const stepStates = {
  pending: 'todo',
  running: 'live',
  waiting: 'waiting',
  unknown: 'waiting',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'stopped',
} as const satisfies Record<StepStatus, TimelineState>;

const detailStates = {
  pending: 'pending',
  running: 'running',
  waiting: 'waiting',
  unknown: 'waiting',
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled',
} as const satisfies Record<StepStatus, OutputOf<'runsStep'>['state']>;

/**
 * Folds the states of a stage's steps into the stage's state; the first rule that matches wins.
 * @param states The display states of the stage's steps.
 * @returns The stage's display state.
 */
export function stageState(states: readonly TimelineState[]): TimelineState {
  if (states.includes('failed')) return 'failed';
  if (states.includes('live')) return 'live';
  if (states.includes('waiting')) return 'waiting';
  if (states.length > 0 && states.every((state) => state === 'done')) return 'done';
  if (states.includes('stopped')) return 'stopped';
  return 'todo';
}

/**
 * Picks the tag a step row shows: an unknown outcome, a person wait, a timed wait on other work of a waiting run by how many runs or pull requests hold it, the step a parked run stopped at, how far the card comment of a succeeded `opened` step got, or what a succeeded step's output shows it skipped or refused.
 * @param step The step.
 * @param run The run.
 * @param current Whether the run is at this step.
 * @param told How far the run's `opened` card comment got, when it owes one.
 * @returns The tag, or undefined for none.
 */
function tagOf(
  step: StepRecord,
  run: RunRecord,
  current: boolean,
  told: OwedWriteStatus | undefined,
): Row['tag'] {
  if (step.status === 'unknown') return { text: 'Checking outcome', tone: 'wait' };
  if (step.status === 'waiting' && run.waiting_on === 'person')
    return { text: 'Waiting', tone: 'wait' };
  const held = step.status === 'waiting' && run.status === 'waiting' ? waitHeld(step) : undefined;
  if (held !== undefined)
    return { text: `Held by ${holdersText(held.total ?? held.by.length)}`, tone: 'wait' };
  if (current && run.status === 'parked') return { text: 'Parked', tone: 'bad' };
  if (step.status !== 'succeeded') return undefined;
  return step.name === 'opened' && told !== undefined ? toldNotes[told] : noteOf(step);
}

/**
 * Places a step on the run's clock, in seconds since the run started.
 * @param step The step.
 * @param run The run.
 * @param now The end of a step still going.
 * @returns The span, or undefined before the run or the step started.
 */
function spanOf(step: StepRecord, run: RunRecord, now: Date): Span | undefined {
  if (run.started_at === null || step.started_at === null) return undefined;
  return {
    start: secondsBetween(run.started_at, step.started_at),
    end: secondsBetween(run.started_at, step.finished_at ?? now),
  };
}

/**
 * Builds one stage row from its steps, labelled as the run's workflow names the stage, else by its number; hidden steps count toward the stage's state but are not listed.
 * @param stage The zero-based stage.
 * @param steps The stage's steps in run order.
 * @param run The run.
 * @param now The end of anything still going.
 * @param current The step the run is at.
 * @param told How far the run's `opened` card comment got, when it owes one.
 * @returns The stage row, numbered from one.
 */
function stageRow(
  stage: number,
  steps: readonly StepRecord[],
  run: RunRecord,
  now: Date,
  current: StepRecord | undefined,
  told: OwedWriteStatus | undefined,
): TimelineStage {
  const rows = steps.flatMap((step): Row[] => {
    if (step.display === 'hidden') return [];
    const span = spanOf(step, run, now);
    const tag = tagOf(step, run, step === current, told);
    return [
      {
        id: step.id,
        label: step.name.slice(0, 200),
        state: stepStates[step.status],
        kind: step.display,
        ...(span === undefined ? {} : { span }),
        ...(tag === undefined ? {} : { tag }),
      },
    ];
  });
  const spans = rows.flatMap((row) => row.span ?? []);
  return {
    id: `stage-${stage + 1}`,
    label: stageLabel(run.workflow, stage) ?? `Stage ${stage + 1}`,
    number: stage + 1,
    state: stageState(steps.map((step) => stepStates[step.status])),
    ...(spans.length === 0
      ? {}
      : {
          span: {
            start: Math.min(...spans.map((span) => span.start)),
            end: Math.max(...spans.map((span) => span.end)),
          },
        }),
    steps: rows.slice(0, 500),
  };
}

/**
 * Builds a run's timeline from its steps: one row per stage that has steps, and `now` in seconds since the run started, stopping at its finish.
 * @param run The run.
 * @param steps The run's steps in run order.
 * @param now The present time.
 * @param told How far the run's `opened` card comment got, when it owes one.
 * @returns The timeline.
 */
export function timelineOf(
  run: RunRecord,
  steps: readonly StepRecord[],
  now: Date,
  told?: OwedWriteStatus,
): OutputOf<'runsTimeline'> {
  const end = run.finished_at ?? now;
  const current = currentStep(steps);
  const stages = Map.groupBy(steps, (step) => step.stage);
  return {
    now: secondsBetween(run.started_at, end),
    stages: [...stages.keys()]
      .toSorted((left, right) => left - right)
      .slice(0, 50)
      .map((stage) => stageRow(stage, stages.get(stage) ?? [], run, end, current, told)),
  };
}

/**
 * Says who paid for one request: no stored key means the workspace key; a stored key is the requester's own, or another member's subscription, which serves every run of the workspace.
 * @param row The request.
 * @param requester The member who started the run, or null.
 * @returns Who paid, with the paying member's email.
 */
export function payerOf(row: RequestRow, requester: string | null): Request['paidBy'] {
  if (row.payer_id === null || row.payer_email === null) return { kind: 'workspace' };
  return { kind: row.payer_id === requester ? 'own' : 'lent', owner: row.payer_email };
}

/**
 * Maps one request row to the wire.
 * @param row The request.
 * @param requester The member who started the run, or null.
 * @returns The request as the step detail lists it.
 */
export function requestOf(row: RequestRow, requester: string | null): Request {
  return {
    at: row.recorded_at.toISOString(),
    model: row.model,
    tokens: {
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
    },
    costMicroUsd: row.cost_micro_usd,
    complete: row.complete,
    paidBy: payerOf(row, requester),
  };
}

/**
 * Builds the detail panel of one step: where it ran, when, how long, its tokens and cost, its latest model requests, what it produced, and the end of each failed check's output when it kept some. The step's cost and each request's are null for a reader who may not see costs.
 * @param step The step.
 * @param ranOn The runtime of its latest session, or null when it had none.
 * @param usage All its model requests, for the totals.
 * @param requests Its latest requests, newest last.
 * @param costs Whether the reader may see costs.
 * @returns The step detail; tokens are null when it made no request.
 */
export function stepDetail(
  step: StepRecord,
  ranOn: string | null,
  usage: readonly RequestUsage[],
  requests: readonly Request[],
  costs: boolean,
): OutputOf<'runsStep'> {
  const sum = (pick: (request: RequestUsage) => number): number =>
    usage.reduce((total, request) => total + pick(request), 0);
  const kept = KeptOutputs.safeParse(step.output);
  const summary = summaryOf(step);
  return {
    stepId: step.id,
    name: step.name.slice(0, 200),
    kind: step.kind,
    state: detailStates[step.status],
    attempt: step.attempt,
    ranOn,
    startedAt: step.started_at?.toISOString() ?? null,
    tookSeconds:
      step.finished_at === null ? null : secondsBetween(step.started_at, step.finished_at),
    tokens:
      usage.length === 0
        ? null
        : {
            input: sum((request) => request.input_tokens),
            output: sum((request) => request.output_tokens),
          },
    costCents: costs ? cents(sum((request) => request.cost_micro_usd)) : null,
    requests: requests
      .slice(-200)
      .map((request) => (costs ? request : { ...request, costMicroUsd: null })),
    ...(kept.success
      ? {
          outputs: kept.data.outputs
            .slice(0, 20)
            .map(({ check, tail }) => ({ check: check.slice(0, 200), tail: tail.slice(-8192) })),
        }
      : {}),
    ...(summary === undefined ? {} : { summary }),
  };
}

/**
 * Reads the latest 200 model requests of a step in one query, each with the member whose stored key paid; it walks sessions by step, then the primary keys of usage, credential_usage, credentials and members.
 * @param reader The database.
 * @param runId The run.
 * @param stepId The step.
 * @returns The rows, newest first.
 */
async function requestRows(
  reader: Database,
  runId: string,
  stepId: string,
): Promise<readonly RequestRow[]> {
  return reader
    .selectFrom('usage')
    .innerJoin('sessions', 'sessions.id', 'usage.session_id')
    .leftJoin('credential_usage', (join) =>
      join
        .onRef('credential_usage.session_id', '=', 'usage.session_id')
        .onRef('credential_usage.request_key', '=', 'usage.request_key'),
    )
    .leftJoin('credentials', 'credentials.id', 'credential_usage.credential_id')
    .leftJoin('members', 'members.id', 'credentials.member_id')
    .select([
      'usage.recorded_at',
      'usage.model',
      'usage.input_tokens',
      'usage.output_tokens',
      'usage.cache_read_tokens',
      'usage.cache_write_tokens',
      'usage.cost_micro_usd',
      'usage.complete',
      'credentials.member_id as payer_id',
      'members.email as payer_email',
    ])
    .where('sessions.step_id', '=', stepId)
    .where('usage.run_id', '=', runId)
    .orderBy('usage.recorded_at', 'desc')
    .orderBy('usage.request_key', 'desc')
    .limit(200)
    .execute();
}

/**
 * Reads a run's steps in run order.
 * @param database The typed database.
 * @param run The run.
 * @returns The parsed steps, or the problem.
 */
async function stepsOf(database: Database, run: RunRecord) {
  const rows = await read(database, (reader) =>
    reader.selectFrom('steps').selectAll().where('run_id', '=', run.id).orderBy('seq').execute(),
  );
  if (!rows.ok) return rows;
  const steps: StepRecord[] = [];
  for (const row of rows.value) {
    const parsed = parseRow(stepRow, 'steps', row.id, row);
    if (!parsed.ok) return parsed;
    steps.push(parsed.value);
  }
  return ok(steps);
}

/**
 * Reads how far the card comment a run's `opened` step owes got.
 * @param database The typed database.
 * @param runId The run.
 * @returns The write's status, undefined when the run owes none, or the database failure.
 */
async function toldOf(
  database: Database,
  runId: string,
): Promise<Result<OwedWriteStatus | undefined, DatabaseFailure>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('owed_writes')
      .select('status')
      .where('run_id', '=', runId)
      .where('slot', 'in', [commentSlot('opened', runId), legacyOpenedSlot])
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  return row.ok ? ok(row.value?.status) : row;
}

/**
 * Builds the handler that reads a run's stages and steps.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsTimeline(dependencies: RunDependencies): Handler<'runsTimeline'> {
  const { database } = dependencies;
  return async (input, context) => {
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    const steps = await stepsOf(database, found.value.run);
    if (!steps.ok) return steps;
    const told = await toldOf(database, found.value.run.id);
    if (!told.ok) return told;
    return ok(timelineOf(found.value.run, steps.value, new Date(), told.value));
  };
}

/**
 * Builds the handler that reads one step of a run for the detail panel.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsStep(dependencies: RunDependencies): Handler<'runsStep'> {
  const { database } = dependencies;
  return async (input, context) => {
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    const loaded = await read(database, async (reader) => ({
      step: await reader
        .selectFrom('steps')
        .selectAll()
        .where('id', '=', input.stepId)
        .where('run_id', '=', input.runId)
        .executeTakeFirst(),
      session: await reader
        .selectFrom('sessions')
        .select('runtime')
        .where('step_id', '=', input.stepId)
        .orderBy('opened_at', 'desc')
        .limit(1)
        .executeTakeFirst(),
      usage: await reader
        .selectFrom('usage')
        .innerJoin('sessions', 'sessions.id', 'usage.session_id')
        .select(['usage.input_tokens', 'usage.output_tokens', 'usage.cost_micro_usd'])
        .where('sessions.step_id', '=', input.stepId)
        .where('usage.run_id', '=', input.runId)
        .execute(),
      requests: await requestRows(reader, input.runId, input.stepId),
    }));
    if (!loaded.ok) return loaded;
    const { step, session, usage, requests } = loaded.value;
    if (step === undefined)
      return err(problem(errors, 'error_step_not_found', { run: input.runId, step: input.stepId }));
    const parsed = parseRow(stepRow, 'steps', step.id, step);
    if (!parsed.ok) return parsed;
    const requester = found.value.run.requested_by;
    const listed = requests.toReversed().map((row) => requestOf(row, requester));
    const costs = seesCosts(context.scope);
    return ok(stepDetail(parsed.value, session?.runtime ?? null, usage, listed, costs));
  };
}
