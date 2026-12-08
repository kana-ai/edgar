import { routes } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import {
  payerOf,
  requestOf,
  stageState,
  stepDetail,
  timelineOf,
  type OwedWriteStatus,
  type RequestRow,
} from '../../src/handlers/timeline';
import { runRecord, stepRecord } from './seed';

const now = new Date('2026-01-01T10:05:10Z');

describe('stageState', () => {
  test('lets the first matching rule win', () => {
    expect([
      stageState(['done', 'failed', 'live']),
      stageState(['done', 'live', 'waiting']),
      stageState(['done', 'waiting']),
      stageState(['done', 'done']),
      stageState(['done', 'stopped']),
      stageState(['done', 'todo']),
      stageState([]),
    ]).toEqual(['failed', 'live', 'waiting', 'done', 'stopped', 'todo', 'todo']);
  });
});

describe('timelineOf', () => {
  test('groups steps into one-based stages on the run clock and hides hidden steps', () => {
    const steps = [
      stepRecord(),
      stepRecord({
        id: '0195f0a0-0000-7000-8000-0000000000c2',
        name: 'record',
        seq: 2,
        kind: 'local',
        display: 'hidden',
      }),
      stepRecord({
        id: '0195f0a0-0000-7000-8000-0000000000c3',
        name: 'push',
        seq: 3,
        stage: 1,
        kind: 'remote',
        display: 'commit',
        status: 'unknown',
        delivery: 'lookup',
        call_key: 'a'.repeat(64),
        finished_at: null,
      }),
    ];
    const timeline = routes.runsTimeline.output.parse(timelineOf(runRecord(), steps, now));
    expect(timeline).toEqual({
      now: 300,
      stages: [
        {
          id: 'stage-1',
          label: 'Stage 1',
          number: 1,
          state: 'done',
          span: { start: 10, end: 70 },
          steps: [
            {
              id: '0195f0a0-0000-7000-8000-0000000000c1',
              label: 'plan',
              state: 'done',
              kind: 'model',
              span: { start: 10, end: 70 },
            },
          ],
        },
        {
          id: 'stage-2',
          label: 'Stage 2',
          number: 2,
          state: 'waiting',
          span: { start: 10, end: 300 },
          steps: [
            {
              id: '0195f0a0-0000-7000-8000-0000000000c3',
              label: 'push',
              state: 'waiting',
              kind: 'commit',
              span: { start: 10, end: 300 },
              tag: { text: 'Checking outcome', tone: 'wait' },
            },
          ],
        },
      ],
    });
  });

  test("labels each stage from the run's workflow, and numbers a stage it declares no label for", () => {
    const steps = [
      stepRecord(),
      stepRecord({ id: '0195f0a0-0000-7000-8000-0000000000c2', seq: 2, stage: 1 }),
      stepRecord({ id: '0195f0a0-0000-7000-8000-0000000000c3', seq: 3, stage: 7 }),
    ];
    const labels = (workflow: string) =>
      timelineOf(runRecord({ workflow }), steps, now).stages.map((stage) => stage.label);
    expect(labels('window.investigate')).toEqual(['Evidence', 'Investigate', 'Stage 8']);
    expect(labels('card.flow')).toEqual(['Stage 1', 'Stage 2', 'Stage 8']);
  });

  test('tags the step a parked run stopped at and a person wait', () => {
    const parked = runRecord({ status: 'parked', park_reason: 'Workflow changed' });
    const waiting = runRecord({ status: 'waiting', waiting_on: 'person', wake_at: now });
    const failed = stepRecord({ status: 'failed' });
    const asking = stepRecord({
      kind: 'wait',
      display: 'tool',
      status: 'waiting',
      finished_at: null,
    });
    expect([
      timelineOf(parked, [failed], now).stages[0]?.steps[0]?.tag,
      timelineOf(waiting, [asking], now).stages[0]?.steps[0]?.tag,
    ]).toEqual([
      { text: 'Parked', tone: 'bad' },
      { text: 'Waiting', tone: 'wait' },
    ]);
  });

  test('tags a timed wait on other work by how many runs or pull requests hold it, and leaves a plain timed wait untagged', () => {
    const waiting = runRecord({ status: 'waiting', waiting_on: 'time', wake_at: now });
    const holder = { title: 'Upgrade docling', why: 'named' };
    const wait = (by: { title: string; why: string }[]) =>
      stepRecord({
        name: 'plan-overlap-wait',
        kind: 'wait',
        display: 'tool',
        status: 'waiting',
        finished_at: null,
        input: by.length === 0 ? {} : { holding: { until: '2026-01-01T10:35:10.000Z', by } },
      });
    expect([
      timelineOf(waiting, [wait([holder])], now).stages[0]?.steps[0]?.tag,
      timelineOf(waiting, [wait([holder, holder])], now).stages[0]?.steps[0]?.tag,
      timelineOf(waiting, [wait([])], now).stages[0]?.steps[0]?.tag,
    ]).toEqual([
      { text: 'Held by another run or pull request', tone: 'wait' },
      { text: 'Held by 2 other runs or pull requests', tone: 'wait' },
      undefined,
    ]);
  });

  test('a parked run at a wait on other work shows Parked, not the holders', () => {
    const parked = runRecord({ status: 'parked', park_reason: 'Workflow changed' });
    const wait = stepRecord({
      name: 'plan-overlap-wait',
      kind: 'wait',
      display: 'tool',
      status: 'waiting',
      finished_at: null,
      input: { holding: { until: '2026-01-01T10:35:10.000Z', by: [{ title: 'A', why: 'named' }] } },
    });
    expect(timelineOf(parked, [wait], now).stages[0]?.steps[0]?.tag).toEqual({
      text: 'Parked',
      tone: 'bad',
    });
  });

  test('tags a step that succeeded without doing what its name says', () => {
    const base = stepRecord({
      name: 'base',
      kind: 'remote',
      display: 'tool',
      output: { proof: 'not_a_bug' },
    });
    const parked = runRecord({ status: 'parked', park_reason: 'Workflow changed' });
    expect([
      timelineOf(runRecord(), [base], now).stages[0]?.steps[0]?.tag,
      timelineOf(parked, [{ ...base, status: 'unknown' }], now).stages[0]?.steps[0]?.tag,
    ]).toEqual([
      { text: 'Skipped: not a bug card', tone: 'muted' },
      { text: 'Checking outcome', tone: 'wait' },
    ]);
  });

  test('tags the step that tells the card the pull request is open by how its comment went', () => {
    const opened = stepRecord({ name: 'opened', kind: 'local', display: 'tool' });
    const tagged = (told: OwedWriteStatus | undefined) =>
      timelineOf(runRecord(), [opened], now, told).stages[0]?.steps[0]?.tag;
    expect([tagged('failed'), tagged('settled'), tagged('sending'), tagged(undefined)]).toEqual([
      { text: 'Card not told', tone: 'bad' },
      { text: 'Card told', tone: 'good' },
      { text: 'Telling the card', tone: 'wait' },
      undefined,
    ]);
  });

  test('leaves spans out before the run starts', () => {
    const pending = runRecord({ status: 'pending', started_at: null });
    const timeline = timelineOf(
      pending,
      [stepRecord({ status: 'pending', started_at: null, finished_at: null })],
      now,
    );
    expect([timeline.now, timeline.stages[0]?.span, timeline.stages[0]?.steps[0]?.span]).toEqual([
      0,
      undefined,
      undefined,
    ]);
  });
});

describe('stepDetail', () => {
  test('sums tokens and cost and passes the route schema', () => {
    const usage = [
      { input_tokens: 100, output_tokens: 10, cost_micro_usd: 15_000 },
      { input_tokens: 50, output_tokens: 5, cost_micro_usd: 6_000 },
    ];
    const detail = routes.runsStep.output.parse(
      stepDetail(stepRecord(), 'claude-code', usage, [], true),
    );
    expect(detail).toEqual({
      stepId: '0195f0a0-0000-7000-8000-0000000000c1',
      name: 'plan',
      kind: 'agent',
      state: 'succeeded',
      attempt: 1,
      ranOn: 'claude-code',
      startedAt: '2026-01-01T10:00:20.000Z',
      tookSeconds: 60,
      tokens: { input: 150, output: 15 },
      costCents: 2,
      requests: [],
    });
  });

  test("shows the end of each failed check's output a refused verify kept, and none for any other step", () => {
    const refused = stepRecord({
      name: 'verify',
      kind: 'remote',
      output: {
        refusal: {
          code: 'error_verify_failed',
          message: 'These checks did not pass: unit (failed).',
        },
        outputs: [{ check: 'unit', tail: 'FAIL tests/a.test.ts\nexpected 1, got 2' }],
      },
    });
    const detail = routes.runsStep.output.parse(stepDetail(refused, null, [], [], true));
    expect(detail.outputs).toEqual([
      { check: 'unit', tail: 'FAIL tests/a.test.ts\nexpected 1, got 2' },
    ]);
    const plain = stepRecord({ output: { refusal: { code: 'x', message: 'y' }, outputs: [] } });
    expect(stepDetail(plain, null, [], [], true)).not.toHaveProperty('outputs');
  });

  test('carries what the step produced, read from its output', () => {
    const answer = { decision: 'work', reason: 'The timeout is missing.', facts: [] };
    const step = stepRecord({ name: 'triage', output: { text: JSON.stringify(answer) } });
    const detail = routes.runsStep.output.parse(stepDetail(step, null, [], [], true));
    expect(detail.summary).toEqual({
      lines: ['Decided to work on it.', 'The timeout is missing.'],
    });
    expect(stepDetail(stepRecord(), null, [], [], true)).not.toHaveProperty('summary');
  });

  test('shows an unknown outcome as waiting, with no tokens and no time taken', () => {
    const step = stepRecord({ status: 'unknown', finished_at: null });
    expect(stepDetail(step, null, [], [], true)).toMatchObject({
      state: 'waiting',
      tokens: null,
      tookSeconds: null,
      costCents: 0,
    });
  });
});

describe('payerOf', () => {
  const ada = '0195f0a0-0000-7000-8000-0000000000d1';
  const row: RequestRow = {
    recorded_at: new Date('2026-01-01T10:01:00Z'),
    model: 'test-model',
    input_tokens: 100,
    output_tokens: 10,
    cache_read_tokens: 5,
    cache_write_tokens: 1,
    cost_micro_usd: 1_000,
    complete: true,
    payer_id: null,
    payer_email: null,
  };

  test('shows a reader who may not see costs no step cost and no request cost, and an Admin both', () => {
    const listed = [requestOf(row, ada)];
    const hidden = routes.runsStep.output.parse(
      stepDetail(stepRecord(), null, [row], listed, false),
    );
    const shown = routes.runsStep.output.parse(stepDetail(stepRecord(), null, [row], listed, true));
    expect([
      hidden.costCents,
      hidden.requests?.map((request) => request.costMicroUsd),
      shown.costCents,
      shown.requests?.map((request) => request.costMicroUsd),
    ]).toEqual([null, [null], 0, [1_000]]);
  });

  test("no stored key is the workspace key; the requester's key is their own; anyone else's is lent", () => {
    expect(payerOf(row, ada)).toEqual({ kind: 'workspace' });
    const paid = { ...row, payer_id: ada, payer_email: 'ada@example.com' };
    expect(payerOf(paid, ada)).toEqual({ kind: 'own', owner: 'ada@example.com' });
    expect(payerOf(paid, null)).toEqual({ kind: 'lent', owner: 'ada@example.com' });
  });

  test('maps a row to the wire and passes the route schema', () => {
    const detail = stepDetail(stepRecord(), 'claude-code', [row], [requestOf(row, ada)], true);
    expect(routes.runsStep.output.parse(detail).requests).toEqual([
      {
        at: '2026-01-01T10:01:00.000Z',
        model: 'test-model',
        tokens: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1 },
        costMicroUsd: 1_000,
        complete: true,
        paidBy: { kind: 'workspace' },
      },
    ]);
  });
});
