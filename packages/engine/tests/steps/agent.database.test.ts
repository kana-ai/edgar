import { afterAll, describe, expect, test } from 'bun:test';
import { ok, type ProviderError, type StepId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import {
  redactor,
  runtimeFailure,
  stepTimedOut,
  type RuntimeEvent,
  type TurnInput,
  type Usage,
} from '@edgar/runtime';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { z } from 'zod';
import { defaultRetryPolicy } from '../../src/budget/budget';
import { endedText } from '../../src/delivery/endings';
import { budgetSignal } from '../../src/steps/budget';
import type { AgentPort, AgentRequest, Answered } from '../../src/steps/port';
import { outcomeUnknownText } from '../../src/steps/resume';
import { replyAgainText } from '../../src/steps/turn';
import { outageTriesInRow, shutdownReason } from '../../src/machine/decide';
import { defineAgentStep } from '../../src/steps/define';
import { executeStep, insertStep } from '../../src/steps/execute';
import { requeuesOf, type StepOutcome, type StepRow } from '../../src/steps/settle';
import type { Fence } from '../../src/store/leases';
import { sendSignal } from '../../src/store/signals';
import {
  answersTold,
  claimRun,
  release,
  runningRun,
  seedAnswerer,
  seedCardThread,
  startRun,
  toldOf,
} from '../seed';

const fresh = await freshDatabase();
const database = fresh.database;
const runFolder = await mkdtemp(join(tmpdir(), 'edgar-agent-'));

afterAll(async () => {
  await fresh.drop();
  await rm(runFolder, { recursive: true, force: true });
});

const agentStep = defineAgentStep({
  name: 'implement',
  stage: 0,
  kind: 'agent',
  agent: 'builder',
  retry: defaultRetryPolicy,
  input: z.unknown(),
  output: z.strictObject({ text: z.string(), model: z.string(), fallback: z.boolean() }),
  task: () => ({ prompt: 'Fix the bug.', agent: 'careful-builder', timeoutMinutes: 45 }),
});

const usage: Usage = {
  model: 'claude-sonnet-5-5',
  inputTokens: 1_000,
  outputTokens: 200,
  cacheReadTokens: 5_000,
  cacheWriteTokens: 100,
  complete: true,
};

/** One scripted turn of the fake runtime. */
type Script = (
  request: AgentRequest,
  input: TurnInput,
  signal: AbortSignal,
) => AsyncIterable<RuntimeEvent>;

/** What the fake runtime saw. */
interface Seen {
  readonly requests: AgentRequest[];
  readonly messages: string[];
  disposed: number;
}

/**
 * Builds the fake runtime port: each open plays the script and records the request, the message and the disposal.
 * @param script The turn.
 * @param answered The model the session says answered.
 * @returns The port and what it saw.
 */
function fakePort(
  script: Script,
  answered: Answered = { model: usage.model, fallback: false },
): { readonly port: AgentPort; readonly seen: Seen } {
  const seen: Seen = { requests: [], messages: [], disposed: 0 };
  const port: AgentPort = {
    open: (request) => {
      seen.requests.push(request);
      return Promise.resolve(
        ok({
          runtime: 'edgar',
          resumes: true,
          model: usage.model,
          prefixSha256: '0'.repeat(64),
          definitionSha256: '1'.repeat(64),
          runFolder,
          redact: redactor([]),
          answered: () => answered,
          handle: {
            id: request.sessionId,
            turn: (input, signal) => {
              seen.messages.push(input.message);
              return script(request, input, signal);
            },
            [Symbol.asyncDispose]: () => {
              seen.disposed += 1;
              return Promise.resolve();
            },
          },
        }),
      );
    },
  };
  return { port, seen };
}

/**
 * Builds a script that yields events, then ends the turn.
 * @param events The events before the end.
 * @param outcome How the turn ends.
 * @returns The script.
 */
function scripted(
  events: readonly RuntimeEvent[],
  outcome: RuntimeEvent = { type: 'turn.ended', outcome: 'completed' },
): Script {
  return async function* () {
    for (const event of events) yield event;
    yield outcome;
  };
}

/**
 * Creates the agent step of a held run.
 * @param fence The holder's fence.
 * @returns The step id.
 */
async function stepOf(fence: Fence): Promise<StepId> {
  const inserted = await transaction(database, (open) =>
    insertStep(open, {
      base: { runId: fence.runId, actor: { kind: 'holder', fence }, release },
      definition: agentStep,
      seq: 0,
      iteration: 0,
      input: 'issue-7',
    }),
  );
  if (!inserted.ok)
    throw new Error('the agent step could not be created', { cause: inserted.error });
  return inserted.value;
}

/**
 * Runs the agent step once as the holder of a fence.
 * @param fence The holder's fence.
 * @param step The step.
 * @param port The runtime port.
 * @returns Where the step and run ended up.
 */
async function execute(fence: Fence, step: StepId, port: AgentPort): Promise<StepOutcome> {
  const row = await database
    .selectFrom('steps')
    .select(['status', 'attempt', 'input'])
    .where('id', '=', step)
    .executeTakeFirstOrThrow();
  const stepRow: StepRow = {
    id: step,
    status: row.status,
    attempt: row.attempt,
    callKey: null,
    input: row.input,
  };
  const execution = {
    database,
    fence,
    release,
    signal: new AbortController().signal,
    deadline: new Date(Date.now() + 3_600_000),
    random: () => 0.5,
    leaseUntil: () => Date.now() + 30_000,
    log: () => undefined,
    agents: port,
  };
  const outcome = await executeStep(execution, agentStep, stepRow);
  if (!outcome.ok) throw new Error('the agent step was refused', { cause: outcome.error });
  return outcome.value;
}

/**
 * Reads the state of a run, its step and the step's sessions.
 * @param fence The holder's fence.
 * @param step The step.
 * @returns The rows.
 */
async function state(fence: Fence, step: StepId) {
  const run = await database
    .selectFrom('runs')
    .select([
      'status',
      'waiting_on',
      'wait_signal',
      'budget_micro_usd',
      'spent_micro_usd',
      'failure',
    ])
    .where('id', '=', fence.runId)
    .executeTakeFirstOrThrow();
  const stepRow = await database
    .selectFrom('steps')
    .select(['status', 'output', 'failure', 'attempt'])
    .where('id', '=', step)
    .executeTakeFirstOrThrow();
  const sessions = await database
    .selectFrom('sessions')
    .select(['id', 'status', 'outcome', 'cap_micro_usd'])
    .where('step_id', '=', step)
    .execute();
  const journal = await database
    .selectFrom('step_events')
    .select(['type', 'data'])
    .where('run_id', '=', fence.runId)
    .orderBy('n')
    .execute();
  return { run, step: stepRow, sessions, journal };
}

/**
 * Journals an event of the step at once, as the outcome commit writes it, with the step named in its data.
 * @param fence The holder's fence.
 * @param step The step.
 * @param type A requeue or a retry.
 * @param data The rest of the event's data.
 * @returns Once journaled.
 */
async function journaled(
  fence: Fence,
  step: StepId,
  type: 'run_requeued' | 'step_retry',
  data: Readonly<Record<string, unknown>>,
): Promise<void> {
  await transaction(database, async (open) => {
    const run = await open
      .updateTable('runs')
      .set((builder) => ({ event_count: builder('event_count', '+', 1) }))
      .where('id', '=', fence.runId)
      .returning(['epoch', 'event_count'])
      .executeTakeFirstOrThrow();
    await open
      .insertInto('step_events')
      .values({
        run_id: fence.runId,
        n: run.event_count,
        step_id: type === 'step_retry' ? step : null,
        epoch: run.epoch,
        type,
        actor_kind: 'engine',
        actor_id: 'scheduler',
        release,
        data: jsonb({ ...data, step }),
      })
      .execute();
    return ok(undefined);
  });
}

/**
 * A turn that fails at once with an overloaded model, paying for nothing.
 * @returns The script.
 */
function overloadedTurn(): Script {
  return scripted([], {
    type: 'turn.ended',
    outcome: 'failed',
    failure: runtimeFailure('error_runtime_overloaded', {
      runtime: 'edgar',
      operation: 'messages',
      retry: 'temporary',
      progress: 'not_sent',
      vendorCode: '529',
      cause: undefined,
    }),
  });
}

/**
 * Records a completed model request of a session of the step now, which is progress.
 * @param fence The holder's fence.
 * @param step The step.
 * @returns Once recorded.
 */
async function answered(fence: Fence, step: StepId): Promise<void> {
  const run = await database
    .selectFrom('runs')
    .select('project_id')
    .where('id', '=', fence.runId)
    .executeTakeFirstOrThrow();
  const session = await database
    .insertInto('sessions')
    .values({
      run_id: fence.runId,
      step_id: step,
      runtime: 'edgar',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
      status: 'closed',
      closed_at: sql<Date>`now()`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: crypto.randomUUID(),
      run_id: fence.runId,
      project_id: run.project_id,
      model: 'test-model',
      input_tokens: 1,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: sql<string>`(SELECT id FROM prices ORDER BY id LIMIT 1)`,
      cost_micro_usd: 0,
      complete: true,
    })
    .execute();
}

/**
 * Lists a session's transcript.
 * @param session The session.
 * @returns Each event's type and data.
 */
function transcript(session: string) {
  return database
    .selectFrom('session_events')
    .select(['type', 'data'])
    .where('session_id', '=', session)
    .orderBy('n')
    .execute();
}

/**
 * Answers a budget question, then claims and starts the woken run again as a new holder.
 * @param fence The old holder's fence.
 * @param payload The answer.
 * @param answeredBy The email of the person who answered, when one is named.
 * @returns The new holder's fence.
 */
async function answer(
  fence: Fence,
  payload:
    | { readonly decision: 'continue'; readonly addMicroUsd: number }
    | { readonly decision: 'stop' }
    | { readonly decision: 'unreadable' },
  answeredBy?: string,
): Promise<Fence> {
  const sent = await transaction(database, (open) =>
    sendSignal(open, {
      runId: fence.runId,
      name: budgetSignal,
      dedupeKey: crypto.randomUUID(),
      payload,
      sender: { kind: 'member', id: 'member-1' },
      release,
      ...(answeredBy === undefined ? {} : { answeredBy, answer: payload.decision }),
    }),
  );
  if (!sent.ok) throw new Error('the answer was refused', { cause: sent.error });
  const again = await claimRun(database, fence.runId);
  await startRun(database, again);
  return again;
}

/**
 * Reads the comment a run's card is owed about how the run ended.
 * @param fence The holder's fence.
 * @returns The comment's text.
 */
async function endedComment(fence: Fence): Promise<unknown> {
  const row = await database
    .selectFrom('owed_writes')
    .select('desired')
    .where('slot', '=', `comment:ended:${fence.runId}`)
    .executeTakeFirstOrThrow();
  return row.desired;
}

describe('the agent step', () => {
  test("opens the session of the agent the task names, in place of the step's own, with the task's timeout", async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const { port, seen } = fakePort(scripted([{ type: 'model.text', text: 'Fixed.' }]));
    expect(await execute(fence, step, port)).toEqual({ step: 'succeeded', run: 'running' });
    expect(seen.requests.map((request) => [request.agent, request.timeoutMinutes])).toEqual([
      ['careful-builder', 45],
    ]);
  });

  test("records the model that answered, and that it was the agent's fallback", async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const { port } = fakePort(scripted([{ type: 'model.text', text: 'Reviewed.' }]), {
      model: 'claude-haiku-5-5',
      fallback: true,
    });
    expect(await execute(fence, step, port)).toEqual({ step: 'succeeded', run: 'running' });
    expect((await state(fence, step)).step.output).toEqual({
      text: 'Reviewed.',
      model: 'claude-haiku-5-5',
      fallback: true,
    });
  });

  test('records the fallback model that answered on the session row', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const { port } = fakePort(scripted([{ type: 'model.text', text: 'Reviewed.' }]), {
      model: 'claude-haiku-5-5',
      fallback: true,
    });
    expect(await execute(fence, step, port)).toEqual({ step: 'succeeded', run: 'running' });
    const sessions = await database
      .selectFrom('sessions')
      .select(['model', 'status'])
      .where('step_id', '=', step)
      .execute();
    expect(sessions).toEqual([{ model: 'claude-haiku-5-5', status: 'closed' }]);
  });

  test('checks the budget first, caps the session at what remains, records usage as it arrives, and succeeds with the reply', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    await database
      .updateTable('runs')
      .set({ spent_micro_usd: 400_000 })
      .where('id', '=', fence.runId)
      .execute();
    const spentSeen: number[] = [];
    const { port, seen } = fakePort(async function* (request) {
      yield { type: 'model.text', text: 'Looking.' };
      const recorded = await request.record('request-1', usage);
      spentSeen.push(recorded.ok ? recorded.value.spent : -1);
      yield { type: 'model.text', text: 'Done.' };
      yield { type: 'turn.ended', outcome: 'completed' };
    });
    expect(await execute(fence, step, port)).toEqual({ step: 'succeeded', run: 'running' });
    const after = await state(fence, step);
    expect([
      seen.requests[0]?.capMicroUsd,
      spentSeen,
      after.run.spent_micro_usd,
      seen.disposed,
    ]).toEqual([600_000, [404_750], 404_750, 1]);
    expect(after.step).toMatchObject({
      status: 'succeeded',
      output: { text: 'Looking.Done.', model: 'claude-sonnet-5-5', fallback: false },
      attempt: 1,
    });
    expect(after.sessions).toMatchObject([
      { status: 'closed', outcome: 'completed', cap_micro_usd: 600_000 },
    ]);
    expect((await transcript(after.sessions[0]?.id ?? '')).map((event) => event.type)).toEqual([
      'model.text',
      'model.text',
      'turn.ended',
    ]);
  });

  test('a crash leaves the step running; recovery resumes the session and answers every unanswered call', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const crashed = fakePort(async function* () {
      yield {
        type: 'tool.requested',
        callId: 'c1',
        tool: 'shell',
        inputSha256: '0'.repeat(64),
        idempotent: false,
      };
      yield {
        type: 'tool.requested',
        callId: 'c2',
        tool: 'fs.read',
        inputSha256: '1'.repeat(64),
        idempotent: true,
      };
      await new Promise(() => undefined);
    });
    const abandoned = execute(fence, step, crashed.port);
    for (let tries = 0; tries < 100 && crashed.seen.messages.length === 0; tries += 1)
      await Bun.sleep(10);
    const sessionId = String(crashed.seen.requests[0]?.sessionId);
    for (let tries = 0; tries < 100 && (await transcript(sessionId)).length < 2; tries += 1)
      await Bun.sleep(10);
    expect((await state(fence, step)).step.status).toBe('running');
    const recovered = fakePort(scripted([{ type: 'model.text', text: 'Checked and finished.' }]));
    expect(await execute(fence, step, recovered.port)).toEqual({
      step: 'succeeded',
      run: 'running',
    });
    expect([
      String(recovered.seen.requests[0]?.sessionId),
      crashed.seen.requests[0]?.resume,
      recovered.seen.requests[0]?.resume,
    ]).toEqual([sessionId, false, true]);
    expect(recovered.seen.messages[0]).toContain(`shell (c1): ${outcomeUnknownText}`);
    expect(recovered.seen.messages[0]).toContain(
      'fs.read (c2): interrupted before its result; run it again',
    );
    const results = (await transcript(sessionId)).filter((event) => event.type === 'tool.result');
    expect(results.map((event) => event.data)).toEqual([
      { callId: 'c1', status: 'outcome_unknown', artifact: null, output: outcomeUnknownText },
    ]);
    expect(Promise.race([abandoned, Bun.sleep(1).then(() => 'still hanging')])).resolves.toBe(
      'still hanging',
    );
  });

  test('a shutdown stops the turn and records nothing: the step stays running, its session open, and the next holder resumes it', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const stopping = fakePort(async function* (_request, _input, signal) {
      yield { type: 'model.text', text: 'Working.' };
      await new Promise((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener('abort', resolve, { once: true });
      });
      yield { type: 'turn.ended', outcome: 'cancelled' };
    });
    const controller = new AbortController();
    const row = await database
      .selectFrom('steps')
      .select(['status', 'attempt', 'input'])
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    const running = executeStep(
      {
        database,
        fence,
        release,
        signal: controller.signal,
        deadline: new Date(Date.now() + 3_600_000),
        random: () => 0.5,
        leaseUntil: () => Date.now() + 30_000,
        log: () => undefined,
        agents: stopping.port,
      },
      agentStep,
      { id: step, status: row.status, attempt: row.attempt, callKey: null, input: row.input },
    );
    for (let tries = 0; tries < 100 && stopping.seen.messages.length === 0; tries += 1)
      await Bun.sleep(10);
    controller.abort(shutdownReason);
    const outcome = await running;
    const after = await state(fence, step);
    expect(outcome.ok ? outcome.value : outcome.error.code).toBe('error_lease_lost');
    expect([after.run.status, after.step.status, after.step.failure]).toEqual([
      'running',
      'running',
      null,
    ]);
    expect(after.sessions).toMatchObject([{ status: 'open', outcome: null }]);
    expect(after.journal.map((event) => event.type)).not.toContain('step_failed');
    expect(stopping.seen.disposed).toBe(1);
    const resumed = fakePort(scripted([{ type: 'model.text', text: 'Finished.' }]));
    expect(await execute(fence, step, resumed.port)).toEqual({ step: 'succeeded', run: 'running' });
    expect([String(resumed.seen.requests[0]?.sessionId), resumed.seen.requests[0]?.resume]).toEqual(
      [String(stopping.seen.requests[0]?.sessionId), true],
    );
  });

  test('a resumed session whose turn completes without a reply is asked once more for it in the same conversation, and that reply is the output', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const stopping = fakePort(async function* (_request, _input, signal) {
      yield { type: 'model.text', text: 'Checking the build.' };
      await new Promise((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener('abort', resolve, { once: true });
      });
      yield { type: 'turn.ended', outcome: 'cancelled' };
    });
    const controller = new AbortController();
    const row = await database
      .selectFrom('steps')
      .select(['status', 'attempt', 'input'])
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    const running = executeStep(
      {
        database,
        fence,
        release,
        signal: controller.signal,
        deadline: new Date(Date.now() + 3_600_000),
        random: () => 0.5,
        leaseUntil: () => Date.now() + 30_000,
        log: () => undefined,
        agents: stopping.port,
      },
      agentStep,
      { id: step, status: row.status, attempt: row.attempt, callKey: null, input: row.input },
    );
    for (let tries = 0; tries < 100 && stopping.seen.messages.length === 0; tries += 1)
      await Bun.sleep(10);
    controller.abort(shutdownReason);
    await running;
    const quiet = fakePort(async function* (_request, input) {
      if (input.message === replyAgainText) yield { type: 'model.text', text: 'Verdict: ship.' };
      yield { type: 'turn.ended', outcome: 'completed' };
    });
    expect(await execute(fence, step, quiet.port)).toEqual({ step: 'succeeded', run: 'running' });
    const output = await database
      .selectFrom('steps')
      .select('output')
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    expect([
      quiet.seen.requests.length,
      quiet.seen.requests[0]?.resume,
      quiet.seen.messages[1],
    ]).toEqual([1, true, replyAgainText]);
    expect(output.output).toMatchObject({ text: 'Verdict: ship.' });
  });

  test('a session a shutdown stopped before the model said anything opens again as a new session with the task, since the runtime may have kept no conversation to resume', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const silent = fakePort(async function* (_request, _input, signal) {
      await new Promise((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener('abort', resolve, { once: true });
      });
      yield { type: 'turn.ended', outcome: 'cancelled' };
    });
    const controller = new AbortController();
    const row = await database
      .selectFrom('steps')
      .select(['status', 'attempt', 'input'])
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    const running = executeStep(
      {
        database,
        fence,
        release,
        signal: controller.signal,
        deadline: new Date(Date.now() + 3_600_000),
        random: () => 0.5,
        leaseUntil: () => Date.now() + 30_000,
        log: () => undefined,
        agents: silent.port,
      },
      agentStep,
      { id: step, status: row.status, attempt: row.attempt, callKey: null, input: row.input },
    );
    for (let tries = 0; tries < 100 && silent.seen.messages.length === 0; tries += 1)
      await Bun.sleep(10);
    controller.abort(shutdownReason);
    await running;
    const fresh = fakePort(scripted([{ type: 'model.text', text: 'Finished.' }]));
    expect(await execute(fence, step, fresh.port)).toEqual({ step: 'succeeded', run: 'running' });
    const first = String(silent.seen.requests[0]?.sessionId);
    const second = String(fresh.seen.requests[0]?.sessionId);
    expect([second === first, fresh.seen.requests[0]?.resume, fresh.seen.messages[0]]).toEqual([
      false,
      false,
      silent.seen.messages[0],
    ]);
    const sessions = await database
      .selectFrom('sessions')
      .select(['id', 'status', 'outcome'])
      .where('step_id', '=', step)
      .execute();
    expect(
      new Map(sessions.map((session) => [session.id, [session.status, session.outcome]])),
    ).toEqual(
      new Map([
        [first, ['closed', 'cancelled']],
        [second, ['closed', 'completed']],
      ]),
    );
  });

  test('a resumed session whose conversation the runtime no longer has opens again as a new session with the task', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const said = fakePort(async function* (_request, _input, signal) {
      yield { type: 'model.text', text: 'Looking.' };
      await new Promise((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener('abort', resolve, { once: true });
      });
      yield { type: 'turn.ended', outcome: 'cancelled' };
    });
    const controller = new AbortController();
    const row = await database
      .selectFrom('steps')
      .select(['status', 'attempt', 'input'])
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    const running = executeStep(
      {
        database,
        fence,
        release,
        signal: controller.signal,
        deadline: new Date(Date.now() + 3_600_000),
        random: () => 0.5,
        leaseUntil: () => Date.now() + 30_000,
        log: () => undefined,
        agents: said.port,
      },
      agentStep,
      { id: step, status: row.status, attempt: row.attempt, callKey: null, input: row.input },
    );
    for (let tries = 0; tries < 100 && said.seen.messages.length === 0; tries += 1)
      await Bun.sleep(10);
    await Bun.sleep(20);
    controller.abort(shutdownReason);
    await running;
    const lost: ProviderError = {
      code: 'error_runtime_conversation_lost',
      kind: 'not_found',
      message: 'claude-code no longer has the conversation of the session it was asked to resume.',
      fix: 'Nothing to do: the step starts a new session with its task.',
      retry: 'permanent',
      progress: 'refused',
      provider: 'claude-code',
      operation: 'turn',
      vendorCode: undefined,
      target: undefined,
      cause: undefined,
    };
    const again = fakePort(async function* (request) {
      if (request.resume) {
        yield { type: 'turn.ended', outcome: 'failed', failure: lost };
        return;
      }
      yield { type: 'model.text', text: 'Finished.' };
      yield { type: 'turn.ended', outcome: 'completed' };
    });
    expect(await execute(fence, step, again.port)).toEqual({ step: 'succeeded', run: 'running' });
    const first = String(said.seen.requests[0]?.sessionId);
    const [resumed, fresh] = again.seen.requests;
    expect([
      String(resumed?.sessionId) === first,
      resumed?.resume,
      String(fresh?.sessionId) === first,
      fresh?.resume,
      again.seen.messages[1],
    ]).toEqual([true, true, false, false, said.seen.messages[0]]);
    const sessions = await database
      .selectFrom('sessions')
      .select(['id', 'status', 'outcome'])
      .where('step_id', '=', step)
      .execute();
    expect(
      new Map(sessions.map((session) => [session.id, [session.status, session.outcome]])),
    ).toEqual(
      new Map([
        [first, ['closed', 'cancelled']],
        [String(fresh?.sessionId), ['closed', 'completed']],
      ]),
    );
  });

  test('budget_stopped leaves the run waiting on a person with a question recommending the original cap; continue raises the cap and resumes the session', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const stopped = fakePort(scripted([], { type: 'turn.ended', outcome: 'budget_stopped' }));
    expect(await execute(fence, step, stopped.port)).toEqual({ step: 'running', run: 'waiting' });
    const waiting = await state(fence, step);
    expect(waiting.run).toMatchObject({
      status: 'waiting',
      waiting_on: 'person',
      wait_signal: budgetSignal,
    });
    expect([waiting.step.status, waiting.sessions.map((session) => session.status)]).toEqual([
      'running',
      ['open'],
    ]);
    expect(waiting.journal.at(-1)).toMatchObject({
      type: 'budget_stop',
      data: {
        question: {
          options: ['continue', 'stop'],
          recommended: 'continue',
          recommendedAddMicroUsd: 1_000_000,
        },
      },
    });
    const again = await answer(fence, { decision: 'continue', addMicroUsd: 500_000 });
    const resumed = fakePort(scripted([], { type: 'turn.ended', outcome: 'budget_stopped' }));
    expect(await execute(again, step, resumed.port)).toEqual({ step: 'running', run: 'waiting' });
    const after = await state(again, step);
    expect([
      after.run.budget_micro_usd,
      resumed.seen.requests[0]?.capMicroUsd,
      resumed.seen.requests[0]?.resume,
    ]).toEqual([1_500_000, 1_500_000, true]);
    expect(after.journal.at(-1)).toMatchObject({
      type: 'budget_stop',
      data: { capMicroUsd: 1_500_000, question: { recommendedAddMicroUsd: 1_000_000 } },
    });
    expect(String(resumed.seen.requests[0]?.sessionId)).toBe(
      String(stopped.seen.requests[0]?.sessionId),
    );
  });

  test('a stop answer fails the step and the run without opening a session', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    await execute(
      fence,
      step,
      fakePort(scripted([], { type: 'turn.ended', outcome: 'budget_stopped' })).port,
    );
    const again = await answer(fence, { decision: 'stop' });
    const never = fakePort(scripted([]));
    expect(await execute(again, step, never.port)).toEqual({ step: 'failed', run: 'failed' });
    expect(never.seen.requests).toEqual([]);
    expect((await state(again, step)).run.failure).toMatchObject({
      code: 'error_run_budget_spent',
    });
  });

  test.each([
    [{ decision: 'continue', addMicroUsd: 500_000 }, ['answered']],
    [{ decision: 'stop' }, ['answered']],
    [{ decision: 'unreadable' }, []],
  ] as const)(
    'a budget answer of %j is told to the thread only once it is taken',
    async (payload, told) => {
      const fence = await runningRun(database);
      await seedCardThread(database, fence.runId);
      const email = await seedAnswerer(database);
      const step = await stepOf(fence);
      const stopped = () =>
        fakePort(scripted([], { type: 'turn.ended', outcome: 'budget_stopped' }));
      await execute(fence, step, stopped().port);
      const again = await answer(fence, payload, email);
      expect(await answersTold(database, fence.runId)).toEqual([]);
      await execute(again, step, stopped().port);
      const updates = await database
        .selectFrom('outbox')
        .select(sql<string | null>`payload->'update'->>'kind'`.as('kind'))
        .where('run_id', '=', fence.runId)
        .where('subscriber', '=', 'notifier')
        .where('dedupe_key', '<>', `${fence.runId}:question`)
        .orderBy('id')
        .execute();
      expect(updates.map((row) => row.kind).filter((kind) => kind !== null)).toEqual([...told]);
      const by = { name: 'Jane Doe', email };
      expect((await answersTold(database, fence.runId)).map((row) => row.payload)).toMatchObject(
        told.length === 0 ? [] : [{ update: { kind: 'answered', by, answer: payload.decision } }],
      );
    },
  );

  test('a spent budget asks a person before any session opens', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    await database
      .updateTable('runs')
      .set({ spent_micro_usd: 1_000_000 })
      .where('id', '=', fence.runId)
      .execute();
    const never = fakePort(scripted([]));
    expect(await execute(fence, step, never.port)).toEqual({ step: 'pending', run: 'waiting' });
    expect([never.seen.requests, (await state(fence, step)).sessions]).toEqual([[], []]);
  });

  test('a late answer to a person grants the deadline window again, so the agent step runs', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    await database
      .updateTable('runs')
      .set({ spent_micro_usd: 1_000_000 })
      .where('id', '=', fence.runId)
      .execute();
    expect(await execute(fence, step, fakePort(scripted([])).port)).toEqual({
      step: 'pending',
      run: 'waiting',
    });
    await database
      .updateTable('runs')
      .set({
        created_at: sql<Date>`now() - interval '2 hours'`,
        deadline_at: sql<Date>`now() - interval '1 hour'`,
      })
      .where('id', '=', fence.runId)
      .execute();
    const again = await answer(fence, { decision: 'continue', addMicroUsd: 1_000_000 });
    const run = await database
      .selectFrom('runs')
      .select(['deadline_at', 'deadline_seconds'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const replied = fakePort(scripted([{ type: 'model.text', text: 'Done.' }]));
    expect(await execute(again, step, replied.port)).toEqual({ step: 'succeeded', run: 'running' });
    expect(run.deadline_seconds).toBe(3_600);
    expect(run.deadline_at.getTime()).toBeGreaterThan(Date.now() + 3_500_000);
  });

  test('a passed deadline fails the run with the recorded failure', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    await database
      .updateTable('runs')
      .set({ deadline_at: new Date(Date.now() - 1_000) })
      .where('id', '=', fence.runId)
      .execute();
    expect(await execute(fence, step, fakePort(scripted([])).port)).toEqual({
      step: 'failed',
      run: 'failed',
    });
    expect((await state(fence, step)).run.failure).toMatchObject({
      code: 'error_run_deadline_passed',
    });
  });

  test('a passed deadline tells the card once, and no thread, that the run ran out of time', async () => {
    const fence = await runningRun(database);
    await seedCardThread(database, fence.runId);
    const step = await stepOf(fence);
    await database
      .updateTable('runs')
      .set({ deadline_at: new Date(Date.now() - 1_000) })
      .where('id', '=', fence.runId)
      .execute();
    await execute(fence, step, fakePort(scripted([])).port);
    expect(await toldOf(database, fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test("a turn stopped at its stage's timeout ends the run out of time, and tells the card to raise timeout_minutes", async () => {
    const fence = await runningRun(database);
    await seedCardThread(database, fence.runId);
    const step = await stepOf(fence);
    const failure = stepTimedOut('edgar', 'implement', 1);
    const late = fakePort(scripted([], { type: 'turn.ended', outcome: 'deadline', failure }));
    expect(await execute(fence, step, late.port)).toEqual({ step: 'failed', run: 'failed' });
    expect((await state(fence, step)).run.failure).toMatchObject({
      code: 'error_runtime_timed_out',
    });
    expect(await endedComment(fence)).toBe(endedText({ stage: 'implement' }));
    expect(await toldOf(database, fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test("a turn stopped at the run's deadline ends the run as past its deadline", async () => {
    const fence = await runningRun(database);
    await seedCardThread(database, fence.runId);
    const step = await stepOf(fence);
    const failure = stepTimedOut('edgar', 'implement', 1);
    const overdue: Script = async function* () {
      await database
        .updateTable('runs')
        .set({ deadline_at: new Date(Date.now() - 1_000) })
        .where('id', '=', fence.runId)
        .execute();
      yield { type: 'turn.ended', outcome: 'deadline', failure };
    };
    expect(await execute(fence, step, fakePort(overdue).port)).toEqual({
      step: 'failed',
      run: 'failed',
    });
    expect((await state(fence, step)).run.failure).toMatchObject({
      code: 'error_run_deadline_passed',
    });
    expect(await endedComment(fence)).toBe(endedText('deadline'));
  });

  test('an agent step whose tries paid for a model call and ended in an outage six times in a row fails as exhausted', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    for (let index = 0; index < outageTriesInRow - 1; index += 1) {
      await answered(fence, step);
      await journaled(fence, step, 'run_requeued', { afterSeconds: 1, kind: 'unavailable' });
    }
    await answered(fence, step);
    const overloaded = fakePort(overloadedTurn());
    expect(await execute(fence, step, overloaded.port)).toEqual({
      step: 'failed',
      run: 'failed',
    });
    expect((await state(fence, step)).step.failure).toMatchObject({
      code: 'error_runtime_overloaded',
      retry: 'exhausted',
    });
  });

  test('an agent step whose tries paid nothing keeps waiting out an overload past six tries, since only the waits bound it', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    for (let index = 0; index < 10; index += 1)
      await journaled(fence, step, 'run_requeued', { afterSeconds: 1, kind: 'unavailable' });
    expect(await execute(fence, step, fakePort(overloadedTurn()).port)).toEqual({
      step: 'pending',
      run: 'pending',
    });
  });

  test("counts an agent step's paid outage tries only since its last retry", async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const outage = { afterSeconds: 1, kind: 'unavailable' };
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    await journaled(fence, step, 'step_retry', { afterSeconds: 1, kind: 'internal' });
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    expect((await requeuesOf(database, fence.runId, step)).outageTries).toBe(1);
  });

  test("counts an agent step's paid outage tries only since its last rate-limit wait", async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const outage = { afterSeconds: 1, kind: 'unavailable' };
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    await journaled(fence, step, 'run_requeued', { afterSeconds: 1, kind: 'rate_limited' });
    await answered(fence, step);
    await journaled(fence, step, 'run_requeued', outage);
    expect((await requeuesOf(database, fence.runId, step)).outageTries).toBe(1);
  });

  test('a rate-limited turn waits out the limit without spending an attempt and resumes the same session', async () => {
    const fence = await runningRun(database);
    const step = await stepOf(fence);
    const failed = fakePort(
      scripted([], {
        type: 'turn.ended',
        outcome: 'failed',
        failure: runtimeFailure('error_runtime_rate_limited', {
          runtime: 'edgar',
          operation: 'messages',
          retry: 'temporary',
          progress: 'refused',
          vendorCode: '429',
          cause: undefined,
        }),
      }),
    );
    expect(await execute(fence, step, failed.port)).toEqual({ step: 'pending', run: 'pending' });
    const backedOff = await state(fence, step);
    expect([
      backedOff.run.status,
      backedOff.step.status,
      backedOff.sessions.map((session) => session.status),
    ]).toEqual(['pending', 'pending', ['open']]);
    expect(backedOff.journal.at(-1)).toMatchObject({ type: 'run_requeued' });
    await database
      .updateTable('runs')
      .set({ ready_at: sql<Date>`now()` })
      .where('id', '=', fence.runId)
      .execute();
    const again = await claimRun(database, fence.runId);
    await startRun(database, again);
    const retried = fakePort(scripted([{ type: 'model.text', text: 'Done.' }]));
    expect(await execute(again, step, retried.port)).toEqual({ step: 'succeeded', run: 'running' });
    expect([
      failed.seen.requests[0]?.resume,
      retried.seen.requests[0]?.resume,
      String(retried.seen.requests[0]?.sessionId),
      (await state(again, step)).step.attempt,
    ]).toEqual([false, true, String(failed.seen.requests[0]?.sessionId), 1]);
  });

  test.each([
    ['permanent', 0, 'permanent'],
    ['temporary', defaultRetryPolicy.attempts - 1, 'exhausted'],
  ] as const)(
    'a %s runtime failure after %p earlier attempts fails the step as %s and closes the session',
    async (retry, attemptsBefore, recorded) => {
      const fence = await runningRun(database);
      const step = await stepOf(fence);
      await database
        .updateTable('steps')
        .set({ attempt: attemptsBefore })
        .where('id', '=', step)
        .execute();
      const failure = runtimeFailure('error_runtime_unexpected', {
        runtime: 'edgar',
        operation: 'messages',
        retry,
        progress: 'refused',
        vendorCode: '429',
        cause: undefined,
      });
      expect(
        await execute(
          fence,
          step,
          fakePort(scripted([], { type: 'turn.ended', outcome: 'failed', failure })).port,
        ),
      ).toEqual({ step: 'failed', run: 'failed' });
      const after = await state(fence, step);
      expect([after.step.failure, after.sessions]).toMatchObject([
        { code: 'error_runtime_unexpected', retry: recorded },
        [{ status: 'closed', outcome: 'failed' }],
      ]);
    },
  );
});
