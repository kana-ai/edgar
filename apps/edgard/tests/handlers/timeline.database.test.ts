import { commentSlot } from '@edgar/extension-workflows';
import { routes } from '@edgar/contracts';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createRunsStep, createRunsTimeline } from '../../src/handlers/timeline';
import { contextOf, seedProject, seedRun, seedStep, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const started = new Date('2026-01-01T10:00:00Z');
const later = (seconds: number): Date => new Date(started.getTime() + seconds * 1000);
const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
/**
 * Adds a member with an example.com address.
 * @param name The local part of the address.
 * @returns The member id.
 */
async function seedMember(name: string): Promise<string> {
  const row = await database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Stores a sealed provider key for a member; the bytes are filler, never a real key.
 * @param member The member id.
 * @returns The credential id.
 */
async function seedCredential(member: string): Promise<string> {
  const row = await database
    .insertInto('credentials')
    .values({
      member_id: member,
      provider: 'anthropic',
      kind: 'api_key',
      sealed: Buffer.alloc(29),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const ada = await seedMember('ada');
const grace = await seedMember('grace');
const run = await seedRun(database, alpha, {
  status: 'running',
  started_at: started,
  requested_by: ada,
});
const other = await seedRun(database, beta, { status: 'running', started_at: started });
const plan = await seedStep(database, run, {
  name: 'plan',
  seq: 1,
  stage: 0,
  status: 'succeeded',
  started_at: later(10),
  finished_at: later(70),
});
await seedStep(database, run, {
  name: 'record',
  seq: 2,
  stage: 0,
  kind: 'local',
  display: 'hidden',
  status: 'succeeded',
  started_at: later(70),
  finished_at: later(70),
});
const build = await seedStep(database, run, {
  name: 'build',
  seq: 3,
  stage: 1,
  status: 'running',
  started_at: later(80),
});
const foreign = await seedStep(database, other, { name: 'plan', seq: 1, stage: 0 });
const price = await database.selectFrom('prices').select('id').executeTakeFirstOrThrow();
const session = await database
  .insertInto('sessions')
  .values({
    run_id: run,
    step_id: plan,
    runtime: 'claude-code',
    model: 'test-model',
    prefix_sha256: Buffer.alloc(32),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
for (const [key, input, cost] of [
  ['request-1', 100, 15_000],
  ['request-2', 50, 6_000],
] as const) {
  await database
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: key,
      run_id: run,
      project_id: alpha,
      model: 'test-model',
      input_tokens: input,
      output_tokens: 10,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: price.id,
      cost_micro_usd: cost,
      complete: true,
    })
    .execute();
}

const review = await seedStep(database, run, {
  name: 'review',
  seq: 4,
  stage: 1,
  status: 'running',
  started_at: later(90),
});
const reviewSession = await database
  .insertInto('sessions')
  .values({
    run_id: run,
    step_id: review,
    runtime: 'claude-code',
    model: 'test-model',
    prefix_sha256: Buffer.alloc(32),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const payers = {
  'request-a': undefined,
  'request-b': await seedCredential(ada),
  'request-c': await seedCredential(grace),
} as const;
for (const [index, [key, credential]] of Object.entries(payers).entries()) {
  await database
    .insertInto('usage')
    .values({
      session_id: reviewSession.id,
      request_key: key,
      run_id: run,
      project_id: alpha,
      model: 'test-model',
      input_tokens: 100 * (index + 1),
      output_tokens: 10,
      cache_read_tokens: 5,
      cache_write_tokens: 1,
      price_id: price.id,
      cost_micro_usd: 1_000,
      complete: index !== 2,
      recorded_at: later(100 + index),
    })
    .execute();
  if (credential !== undefined) {
    await database
      .insertInto('credential_usage')
      .values({ session_id: reviewSession.id, request_key: key, credential_id: credential })
      .execute();
  }
}
await database
  .insertInto('usage')
  .values({
    session_id: reviewSession.id,
    request_key: 'request-elsewhere',
    run_id: other,
    project_id: beta,
    model: 'other-model',
    input_tokens: 9_999,
    output_tokens: 9_999,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    price_id: price.id,
    cost_micro_usd: 9_999,
    complete: true,
    recorded_at: later(200),
  })
  .execute();

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const admin = await contextOf('admin@example.com', { default_role: 'admin' });
const timeline = createRunsTimeline({ database });
const step = createRunsStep({ database });

describe('runsTimeline', () => {
  test('answers the stages of a visible run, hidden steps left out', async () => {
    const answer = await timeline({ runId: run }, viewer);
    if (!answer.ok) throw new Error(`the timeline failed: ${answer.error.code}`);
    const parsed = routes.runsTimeline.output.parse(answer.value);
    expect(
      parsed.stages.map((stage) => [
        stage.number,
        stage.state,
        stage.steps.map((row) => row.label),
      ]),
    ).toEqual([
      [1, 'done', ['plan']],
      [2, 'live', ['build', 'review']],
    ]);
  });

  test('answers not found for a run the member cannot see', async () => {
    expect(await timeline({ runId: other }, viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });

  test('tells each run whether its own opened comment reached the card, though two runs worked the same card', async () => {
    const seeded = async (
      slot: (id: string) => string,
      status: 'settled' | 'failed',
    ): Promise<string> => {
      const id = await seedRun(database, alpha, { status: 'running', started_at: started });
      await seedStep(database, id, {
        name: 'opened',
        seq: 1,
        stage: 0,
        kind: 'local',
        status: 'succeeded',
        started_at: started,
        finished_at: later(1),
      });
      await database
        .insertInto('owed_writes')
        .values({
          extension: 'github',
          target: 'octo/example#9',
          slot: slot(id),
          desired: jsonb('Opened.'),
          run_id: id,
          status,
        })
        .execute();
      return id;
    };
    const first = await seeded((id) => commentSlot('opened', id), 'settled');
    const second = await seeded((id) => commentSlot('opened', id), 'failed');
    const older = await seeded(() => 'comment:opened', 'settled');
    const tagOf = async (id: string) => {
      const answer = await timeline({ runId: id }, viewer);
      if (!answer.ok) throw new Error(`the timeline failed: ${answer.error.code}`);
      return routes.runsTimeline.output.parse(answer.value).stages[0]?.steps[0]?.tag?.text;
    };
    expect([await tagOf(first), await tagOf(second), await tagOf(older)]).toEqual([
      'Card told',
      'Card not told',
      'Card told',
    ]);
  });

  test('passes a database failure through', async () => {
    const answer = await createRunsTimeline({ database: unreachable })({ runId: run }, viewer);
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});

describe('runsStep', () => {
  test('answers where a step ran, its tokens and its cost', async () => {
    const answer = await step({ runId: run, stepId: plan }, admin);
    if (!answer.ok) throw new Error(`the step failed: ${answer.error.code}`);
    expect(routes.runsStep.output.parse(answer.value)).toMatchObject({
      stepId: plan,
      ranOn: 'claude-code',
      tookSeconds: 60,
      tokens: { input: 150, output: 20 },
      costCents: 2,
    });
  });

  test("lists the step's requests newest last, with who paid and never a row of another run", async () => {
    const answer = await step({ runId: run, stepId: review }, admin);
    if (!answer.ok) throw new Error(`the step failed: ${answer.error.code}`);
    const parsed = routes.runsStep.output.parse(answer.value);
    expect(parsed.tokens).toEqual({ input: 600, output: 30 });
    expect(parsed.requests).toEqual([
      {
        at: later(100).toISOString(),
        model: 'test-model',
        tokens: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1 },
        costMicroUsd: 1_000,
        complete: true,
        paidBy: { kind: 'workspace' },
      },
      {
        at: later(101).toISOString(),
        model: 'test-model',
        tokens: { input: 200, output: 10, cacheRead: 5, cacheWrite: 1 },
        costMicroUsd: 1_000,
        complete: true,
        paidBy: { kind: 'own', owner: 'ada@example.com' },
      },
      {
        at: later(102).toISOString(),
        model: 'test-model',
        tokens: { input: 300, output: 10, cacheRead: 5, cacheWrite: 1 },
        costMicroUsd: 1_000,
        complete: false,
        paidBy: { kind: 'lent', owner: 'grace@example.com' },
      },
    ]);
  });

  test('shows a viewer no step cost and no request cost', async () => {
    const answer = await step({ runId: run, stepId: review }, viewer);
    if (!answer.ok) throw new Error(`the step failed: ${answer.error.code}`);
    const parsed = routes.runsStep.output.parse(answer.value);
    expect([parsed.costCents, parsed.requests?.map((request) => request.costMicroUsd)]).toEqual([
      null,
      [null, null, null],
    ]);
  });

  test('answers an empty list for a step that made no request', async () => {
    const answer = await step({ runId: run, stepId: build }, viewer);
    if (!answer.ok) throw new Error(`the step failed: ${answer.error.code}`);
    expect(answer.value.requests).toEqual([]);
  });

  test('answers not found for a step of another run', async () => {
    expect(await step({ runId: run, stepId: foreign }, viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_step_not_found', kind: 'not_found' },
    });
  });

  test('answers not found for a step of a run the member cannot see', async () => {
    expect(await step({ runId: other, stepId: foreign }, viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });
});
