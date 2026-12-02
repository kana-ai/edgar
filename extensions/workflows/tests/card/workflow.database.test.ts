import { afterAll, describe, expect, test } from 'bun:test';
import { microUsd, ok, projectId, workerId, type RunId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { adoptRuns, claimRuns, createRun, type Workflow } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import { cardToPr } from '../../src/card/workflow';
import { drive, ports, world, type World } from '../shared/world';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/** The release that recorded the runs, and the release a deploy brings in. */
const older = 'release-older';
const newer = 'release-newer';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'The button submits twice',
    body: 'Clicking it once sends two requests.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The bouncer upholding the reviewer's finding each round, so the review loop stops short of clean, where the release before this one parked on a person. */
const upheld = JSON.stringify({
  upheld: ['f1'],
  dropped: [],
  risk: 'low',
  riskReason: 'Only the click handler changes',
});

/**
 * The card workflow over a world.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World): Workflow {
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Tells whether a step is one of the stage gates the release brought in.
 * @param name The step's name.
 * @returns True for a gate step.
 */
function gate(name: string): boolean {
  return ['stage-', 'approve-', 'approved-'].some((prefix) => name.startsWith(prefix));
}

/**
 * A value as the release before the stage settings stored it: its project facts had no stages.
 * @param value The value.
 * @returns The value without its stages.
 */
function withoutStages(value: unknown): unknown {
  const older: unknown = JSON.parse(
    JSON.stringify(value, (key, kept: unknown) => (key === 'stages' ? undefined : kept)),
  );
  return older;
}

/** Where a run stood when the deploy came. */
interface Point {
  readonly at: string;
  readonly run: {
    readonly status: 'pending' | 'waiting';
    readonly waitingOn: 'person' | 'time' | null;
  };
  readonly step: 'unknown' | 'waiting';
}

/**
 * The step rows a run of the release before the stage settings recorded along its trail: each step it passed succeeded, a jump wherever the trail did not go on to the next step, a new iteration after each jump back, and the last row as the deploy found it.
 * @param run The run.
 * @param reached The run's trail under the older step list, in order.
 * @param point Where it stood.
 * @returns The rows.
 */
function stepRows(run: RunId, reached: readonly string[], point: Point) {
  const before = flow(world()).steps.filter((step) => !gate(step.name));
  const names = before.map((step) => step.name);
  let iteration = 0;
  return reached.map((name, seq) => {
    const step = before.find((definition) => definition.name === name);
    const next = reached[seq + 1];
    const jumped = next !== undefined && names.indexOf(next) !== names.indexOf(name) + 1;
    const last = seq === reached.length - 1;
    const row = {
      run_id: run,
      name,
      seq,
      iteration,
      stage: step?.stage ?? -1,
      kind: step?.kind ?? 'local',
      display: 'tool',
      max_attempts: 3,
      delivery: step?.kind === 'remote' ? 'idempotent' : null,
      call_key: step?.kind === 'remote' ? 'c'.repeat(64) : null,
      status: last ? point.step : 'succeeded',
      finished_at: last ? null : new Date(),
      jump_to: jumped ? next : null,
    } as const;
    iteration += jumped && names.indexOf(next) <= names.indexOf(name) ? 1 : 0;
    return row;
  });
}

/**
 * Records a run of the release before the stage settings: its trail without the gate steps, under that release's fingerprint, up to the step it stood at.
 * @param trail The steps the run reached under this release, in order.
 * @param point Where it stood.
 * @returns The run.
 */
async function recordedRun(trail: readonly string[], point: Point): Promise<RunId> {
  const workflow = flow(world());
  const passed = trail.filter((name) => !gate(name));
  const reached = passed.slice(0, passed.lastIndexOf(point.at) + 1);
  const slug = `project-${crypto.randomUUID().slice(0, 8)}`;
  const project = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'digest' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const created = await transaction(database, async (open) =>
    ok(
      await createRun(open, {
        projectId: projectId.parse(project.id),
        workflow,
        release: older,
        triggerKey: crypto.randomUUID(),
        title: 'The button submits twice',
        ticket: null,
        requestedBy: null,
        budget: microUsd.parse(1_000_000),
        deadline: new Date(Date.now() + 3_600_000),
        settings: {},
        input: team,
        actor: { kind: 'engine', id: 'test' },
      }),
    ),
  );
  if (!created.ok) throw new Error('the run did not start', { cause: created.error });
  const run = created.value.runId;
  await database
    .insertInto('steps')
    .values(stepRows(run, reached, point))
    .execute();
  if (point.run.status !== 'pending')
    for (const status of ['claimed', 'running'] as const)
      await database.updateTable('runs').set({ status }).where('id', '=', run).execute();
  await database
    .updateTable('runs')
    .set({
      workflow_fingerprint: 'older',
      status: point.run.status,
      waiting_on: point.run.waitingOn,
      wait_signal: point.run.waitingOn === 'person' ? point.at : null,
      wake_at: point.run.waitingOn === 'time' ? sql<Date>`now() + interval '1 day'` : null,
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Takes a run up again under this release from the step it stood at, with every value it stored in the older shape.
 * @param state The world the run carries on in.
 * @param stored What the run stored before the deploy, by step.
 * @param at The step it stood at.
 * @returns Where it ended.
 */
async function carryOn(state: World, stored: ReadonlyMap<string, unknown>, at: string) {
  for (const [name, value] of stored) state.stored.set(name, withoutStages(value));
  return drive(flow(state), state, state.stored.get(at), at);
}

describe('a deploy of the stage settings', () => {
  test('adopts a card run waiting on CI, waiting on a person after the review, or mid-implement, closes the question after the review at once, and each carries on past the gates ahead of it, the parked review loop by planning again', async () => {
    const happy = world();
    const whole = await drive(flow(happy), happy, team);
    const looped = world();
    looped.replies.bounce = upheld;
    const declined = await drive(flow(looped), looped, team);
    const stuck = declined.reached.indexOf('decided', declined.reached.indexOf('decided') + 1);
    const parked = { reached: [...declined.reached.slice(0, stuck + 1), 'park'] };
    const round = z.object({}).loose().parse(looped.stored.get('decided'));
    const stored = new Map([
      ...looped.stored,
      ['park', { ...round, replan: null, asked: ['park'] }],
    ]);
    const points = {
      ci: { at: 'ci-1', run: { status: 'waiting', waitingOn: 'time' }, step: 'waiting' },
      park: { at: 'park', run: { status: 'waiting', waitingOn: 'person' }, step: 'waiting' },
      implement: { at: 'implement', run: { status: 'pending', waitingOn: null }, step: 'unknown' },
    } as const;
    const runs = {
      ci: await recordedRun(whole.reached, points.ci),
      park: await recordedRun(parked.reached, points.park),
      implement: await recordedRun(whole.reached, points.implement),
    };
    await database
      .insertInto('workers')
      .values([
        {
          release: older,
          pid: 1,
          slots: 4,
          started_at: sql<Date>`now() - interval '1 hour'`,
          stopped_at: new Date(),
        },
        { release: newer, pid: 2, slots: 4 },
      ])
      .execute();
    const workflow = flow(world());
    const tally = await adoptRuns(database, { release: newer, workflows: [workflow] });
    const rows = await database
      .selectFrom('runs')
      .select(['id', 'status', 'workflow_fingerprint'])
      .where('id', 'in', Object.values(runs))
      .execute();
    const worker = await database
      .selectFrom('workers')
      .select('id')
      .where('release', '=', newer)
      .executeTakeFirstOrThrow();
    const claimed = await transaction(database, async (open) =>
      ok(
        await claimRuns(open, {
          workerId: workerId.parse(worker.id),
          free: 10,
          after: null,
          workflows: [workflow],
          release: newer,
        }),
      ),
    );
    const closed = await database
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('run_id', '=', runs.park)
      .where('name', '=', 'park')
      .executeTakeFirstOrThrow();
    const resumed = world();
    resumed.answers.push(null);
    const after = {
      ci: await carryOn(world(), happy.stored, 'ci-1'),
      park: await carryOn(resumed, stored, 'park'),
      implement: await carryOn(world(), happy.stored, 'implement'),
    };
    expect(declined.cancelled?.code).toBe('error_flow_declined');
    expect(parked.reached.filter((name) => name === 'review')).toHaveLength(2);
    expect(closed).toEqual({ status: 'succeeded', output: null });
    expect(resumed.asked).toEqual([]);
    expect(tally).toEqual({ ok: true, value: { adopted: 3, failed: 0 } });
    expect(rows.map((row) => row.workflow_fingerprint)).toEqual([
      workflow.fingerprint,
      workflow.fingerprint,
      workflow.fingerprint,
    ]);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
      [runs.ci]: 'waiting',
      [runs.park]: 'pending',
      [runs.implement]: 'pending',
    });
    expect(claimed.ok && claimed.value.map((held) => held.fence.runId).toSorted()).toEqual(
      [runs.park, runs.implement].toSorted(),
    );
    expect(Object.values(after).map((driven) => [driven.failure, driven.waiting])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(after.ci.reached.filter(gate)).toEqual([]);
    expect(after.park.reached.filter(gate)).toEqual([
      'stage-implement',
      'stage-review',
      'stage-bounce',
      'stage-vet',
    ]);
    expect(after.park.reached.at(-1)).toBe('ended');
    expect(after.implement.reached.filter(gate)).toEqual([
      'stage-review',
      'stage-bounce',
      'stage-vet',
    ]);
    expect(after.implement.reached.at(-1)).toBe('ended');
  });
});
