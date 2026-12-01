import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { deploySignal } from '@edgar/engine';
import { afterAll, describe, expect, test } from 'bun:test';
import { runFacts, threadHistory, workspaceFacts } from '../../src/handlers/facts';
import { seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const web = await seedProject(database, 'web');
const api = await seedProject(database, 'api');
const hidden = await seedProject(database, 'hidden');
const visible = new Map([
  [web, 'web'],
  [api, 'api'],
]);
const now = new Date('2026-11-25T12:00:00Z');
const price = await database.selectFrom('prices').select('id').executeTakeFirstOrThrow();

/**
 * Seeds a run with one step and one session, and records one model request on it.
 * @param project The project.
 * @param at When the request was recorded.
 * @param cost Its cost in micro-dollars.
 * @returns Once it is stored.
 */
async function spent(project: string, at: string, cost: number): Promise<void> {
  const run = await seedRun(database, project, { status: 'succeeded', finished_at: now });
  const step = await seedStep(database, run, { name: 'plan', seq: 1, stage: 0 });
  const session = await database
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime: 'claude-code',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: crypto.randomUUID(),
      run_id: run,
      project_id: project,
      model: 'test-model',
      input_tokens: 10,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: price.id,
      cost_micro_usd: cost,
      complete: true,
      recorded_at: new Date(at),
    })
    .execute();
}

await spent(web, '2026-11-25T08:00:00Z', 1_000_000);
await spent(web, '2026-11-23T00:30:00Z', 2_000_000);
await spent(web, '2026-11-22T23:30:00Z', 4_000_000);
await spent(web, '2026-11-17T12:00:00Z', 8_000_000);
await spent(api, '2026-11-24T09:00:00Z', 250_000);
await spent(hidden, '2026-11-25T09:00:00Z', 16_000_000);

await seedRun(database, web, {
  ticket: 'WEB-1',
  title: 'Fix the login page',
  status: 'running',
  started_at: new Date('2026-11-25T11:00:00Z'),
});
await seedRun(database, api, {
  ticket: 'API-2',
  title: 'Rotate keys',
  status: 'waiting',
  waiting_on: 'person',
  wake_at: now,
});
await seedRun(database, web, {
  ticket: 'WEB-3',
  title: 'Merged and deploying',
  status: 'waiting',
  waiting_on: 'signal',
  wait_signal: deploySignal,
  wake_at: now,
});
await seedRun(database, hidden, { title: 'Secret work', status: 'running' });
await seedRun(database, web, { title: 'Chat: hi', status: 'pending', trigger_key: 'answer:ui:x' });
for (const n of [1, 2, 3, 4, 5, 6])
  await seedRun(database, n % 2 === 0 ? web : api, {
    title: `Failed run ${n}`,
    status: 'failed',
    failure: { code: 'error_x', message: `reason ${n}` },
    finished_at: new Date(Date.UTC(2026, 10, 25, n)),
  });
const long = await seedProject(database, 'long');
for (const n of Array.from({ length: 40 }, (_, index) => index))
  await seedRun(database, long, { title: `${'Long title '.repeat(15)}${n}`, status: 'pending' });
await seedRun(database, hidden, {
  title: 'Hidden failure',
  status: 'failed',
  failure: { message: 'hidden reason' },
  finished_at: new Date('2026-11-25T11:30:00Z'),
});

/**
 * Builds the workspace facts and fails the test on a database failure.
 * @param projects The projects the asker sees.
 * @returns The facts.
 */
async function factsOf(projects: ReadonlyMap<string, string> = visible): Promise<string> {
  const facts = await workspaceFacts(database, projects, now, true);
  if (!facts.ok) throw new Error(facts.error.code);
  return facts.value;
}

describe('workspaceFacts', () => {
  test('sums spend by project for today, this week from Monday 00:00 UTC, and the last 7 days', async () => {
    const facts = await factsOf();
    expect(facts).toContain('- web: today $1.00, this week $3.00, last 7 days $7.00');
    expect(facts).toContain('- api: today $0.00, this week $0.25, last 7 days $0.25');
  });

  test('shows no spend to an asker who may not see costs', async () => {
    const facts = await workspaceFacts(database, visible, now, false);
    if (!facts.ok) throw new Error(facts.error.code);
    expect(facts.value).not.toContain('$');
    expect(facts.value).toContain('Spend is shown only to Admins.');
  });

  test('lists the runs running or waiting now, without chat runs or merged runs waiting for their deploy', async () => {
    const facts = await factsOf();
    expect(facts).toContain('- web WEB-1 "Fix the login page": running since 2026-11-25 11:00Z');
    expect(facts).toContain('- api API-2 "Rotate keys": waiting since');
    expect(facts).not.toContain('Chat: hi');
    expect(facts).not.toContain('Merged and deploying');
  });

  test('lists the last five failed runs newest first with their reason', async () => {
    const facts = await factsOf();
    const reasons = [...facts.matchAll(/: reason (\d)/g)].map((match) => match[1]);
    expect(reasons).toEqual(['6', '5', '4', '3', '2']);
    expect(facts).toContain('- web "Failed run 6": failed 2026-11-25 06:00Z: reason 6');
  });

  test('shows nothing of a project the asker does not see', async () => {
    const facts = await factsOf();
    expect(facts).not.toContain('hidden');
    expect(facts).not.toContain('Secret work');
    expect(await factsOf(new Map())).toBe('You see no project, so Edgar has no records to show.');
  });

  test('keeps each part and the whole within its size', async () => {
    const facts = await factsOf(new Map([[long, 'long']]));
    const running = facts.split('\n\n')[0] ?? '';
    expect(running.length).toBeLessThanOrEqual(2000);
    expect(running).toEndWith('(cut to fit)');
    expect(facts.length).toBeLessThanOrEqual(5000);
    expect(facts).toContain('No run failed lately.');
    expect(facts).toContain('No spend in the last 7 days.');
  });
});

describe('runFacts', () => {
  const ended = { started_at: now, finished_at: now };
  /** Older than every failed run the workspace facts list, so this run never enters their last five whatever the test order. */
  const before = new Date('2026-11-24T12:00:00Z');
  test("states a run's title, ticket, state, spend, failure and steps in order", async () => {
    const run = await seedRun(database, web, {
      ticket: 'WEB-9',
      title: 'Fix the cache',
      status: 'failed',
      failure: { message: 'the tests failed' },
      finished_at: before,
    });
    await database
      .updateTable('runs')
      .set({ spent_micro_usd: 1_234_567 })
      .where('id', '=', run)
      .execute();
    await seedStep(database, run, {
      ...ended,
      name: 'plan',
      seq: 1,
      stage: 0,
      status: 'succeeded',
    });
    await seedStep(database, run, { ...ended, name: 'verify', seq: 2, stage: 1, status: 'failed' });
    const facts = await runFacts(database, run, true);
    if (!facts.ok) throw new Error(facts.error.code);
    expect(facts.value.split('\n')).toEqual([
      `Run ${run} in web: WEB-9 "Fix the cache", failed.`,
      'Spent $1.23 of its $5.00 cap.',
      'Failure: the tests failed',
      'Steps, in order:',
      '- plan: succeeded',
      '- verify: failed',
    ]);
  });
});

const member = await database
  .insertInto('members')
  .values({ identity: 'iap:ada@example.com', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();
const thread = await database
  .insertInto('chat_threads')
  .values({ member_id: member.id, run_id: null })
  .returning('id')
  .executeTakeFirstOrThrow();
const answered = await seedRun(database, web, { status: 'succeeded', finished_at: now });
await database
  .insertInto('steps')
  .values({
    run_id: answered,
    name: 'answered',
    seq: 4,
    stage: 1,
    kind: 'local',
    display: 'model',
    max_attempts: 1,
    status: 'succeeded',
    output: jsonb({ said: { answer: 'Two runs failed.', sources: [], sure: true } }),
    started_at: now,
    finished_at: now,
  })
  .execute();
for (const n of Array.from({ length: 12 }, (_, index) => index + 1))
  await database
    .insertInto('chat_messages')
    .values({
      id: crypto.randomUUID(),
      thread_id: thread.id,
      member_id: member.id,
      project_id: n === 11 ? hidden : web,
      body: n === 12 ? 'x'.repeat(4000) : `question ${n}`,
      answer_run_id: n === 10 ? answered : null,
      created_at: new Date(Date.UTC(2026, 10, 25, 9, n)),
    })
    .execute();

describe('threadHistory', () => {
  test("reads the thread's last ten questions in projects the asker sees, oldest first, each with its answer", async () => {
    const history = await threadHistory(database, { member: member.id, runId: null }, visible);
    if (!history.ok) throw new Error(history.error.code);
    const asked = [...history.value.matchAll(/question (\d+)/g)].map((match) => match[1]);
    expect(asked).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10']);
    expect(history.value).toContain('xxxxx (cut to fit)');
    expect(Math.max(...history.value.split('\n').map((line) => line.length))).toBeLessThanOrEqual(
      507,
    );
    expect(history.value).toContain('Asked: question 10\nEdgar answered: Two runs failed.');
    expect(history.value).toContain('Asked: question 9\nEdgar did not answer.');
    expect(history.value.length).toBeLessThanOrEqual(3000);
  });

  test('is empty for a thread with no messages', async () => {
    const history = await threadHistory(database, { member: member.id, runId: answered }, visible);
    expect(history).toEqual({ ok: true, value: '' });
  });
});
