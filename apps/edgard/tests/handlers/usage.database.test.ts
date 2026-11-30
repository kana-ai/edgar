import { routes } from '@edgar/contracts';
import { microUsd } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createUsage } from '../../src/handlers/usage';
import { contextOf, seedProject, seedRun, seedStep, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const price = await database.selectFrom('prices').select('id').executeTakeFirstOrThrow();
const coderSha256 = Buffer.alloc(32, 3);
await database
  .insertInto('agents')
  .values({
    name: 'coder',
    kind: 'permanent',
    definition_path: 'agents/coder/AGENT.md',
    definition: jsonb({}),
    definition_sha256: coderSha256,
  })
  .execute();

/**
 * Seeds a project with one run, one step and one session, written as the engine writes it: no agent id, and the hash of the AGENT.md it ran.
 * @param slug The project's slug.
 * @param runtime The session's runtime.
 * @param agent The hash of the permanent agent the session ran, or null for a definition no permanent agent has.
 * @returns The ids usage rows need.
 */
async function seedSession(slug: string, runtime: 'claude-code' | 'codex', agent: Buffer | null) {
  const project = await seedProject(database, slug);
  const run = await seedRun(database, project);
  const step = await seedStep(database, run, { name: 'plan', seq: 1, stage: 0 });
  const session = await database
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime,
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: agent ?? Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { project, run, session: session.id };
}

/**
 * Records one model request.
 * @param where The project, run and session.
 * @param at When it was recorded.
 * @param cost Its cost in micro-dollars.
 * @param input Its input tokens.
 * @returns Once it is stored.
 */
async function seedUsage(
  where: { readonly project: string; readonly run: string; readonly session: string },
  at: string,
  cost: number,
  input: number,
): Promise<void> {
  await database
    .insertInto('usage')
    .values({
      session_id: where.session,
      request_key: crypto.randomUUID(),
      run_id: where.run,
      project_id: where.project,
      model: 'test-model',
      input_tokens: input,
      output_tokens: input / 10,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: price.id,
      cost_micro_usd: cost,
      complete: true,
      recorded_at: new Date(at),
    })
    .execute();
}

const alpha = await seedSession('alpha', 'claude-code', coderSha256);
const beta = await seedSession('beta', 'codex', null);
await seedUsage(alpha, '2026-01-01T23:59:59.999Z', 15_000, 100);
await seedUsage(alpha, '2026-01-02T00:00:00.000Z', 9_000, 60);
await seedUsage(alpha, '2026-01-03T00:00:00.000Z', 50_000, 500);
await seedUsage(beta, '2026-01-01T12:00:00.000Z', 7_000, 40);

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const admin = await contextOf('admin@example.com', { default_role: 'admin' });
const uncapped = { daily: undefined, monthly: undefined };
const usage = createUsage({ database, spendCaps: uncapped });

/**
 * Reads usage for the first two days of January, checked against the route's schema.
 * @param by The grouping.
 * @param context Who asks.
 * @param more The project or zone asked for.
 * @returns The usage.
 */
async function windowOf(by: string, context = admin, more: Record<string, string> = {}) {
  const query = routes.usage.input.parse({ from: '2026-01-01', to: '2026-01-02', by, ...more });
  const answer = await usage(query, context);
  if (!answer.ok) throw new Error(`the usage failed: ${answer.error.code}`);
  return routes.usage.output.parse(answer.value);
}

describe('usage', () => {
  test('groups a visible window by UTC day, both ends counted', async () => {
    expect(await windowOf('day', viewer)).toEqual({
      rows: [
        {
          key: '2026-01-01',
          project: null,
          cents: 1,
          inputTokens: 100,
          outputTokens: 10,
          runs: 1,
          runtimes: ['claude-code'],
          steps: ['plan'],
          costliestStep: { name: 'plan', cents: 1 },
        },
        {
          key: '2026-01-02',
          project: null,
          cents: 0,
          inputTokens: 60,
          outputTokens: 6,
          runs: 1,
          runtimes: ['claude-code'],
          steps: ['plan'],
          costliestStep: { name: 'plan', cents: 0 },
        },
      ],
      count: 2,
      totalCents: 2,
      nextCursor: null,
    });
  });

  test('counts days in the zone asked for, so spend after midnight UTC stays on the evening it happened', async () => {
    const days = await windowOf('day', admin, { zone: 'America/New_York' });
    expect([days.rows.map((row) => [row.key, row.cents]), days.totalCents]).toEqual([
      [
        ['2026-01-01', 3],
        ['2026-01-02', 5],
      ],
      8,
    ]);
  });

  test('reads one project when asked, and nothing for a project the person cannot see', async () => {
    const beta = await windowOf('project', admin, { project: 'beta' });
    const hidden = await windowOf('project', viewer, { project: 'beta' });
    expect([beta.rows.map((row) => row.key), beta.count, hidden.count]).toEqual([['beta'], 1, 0]);
  });

  test('groups by project, agent and runtime', async () => {
    const pick = (rows: readonly { key: string; project: string | null; cents: number }[]) =>
      rows.map((row) => [row.key, row.project, row.cents]);
    expect([
      pick((await windowOf('project')).rows),
      pick((await windowOf('agent')).rows),
      pick((await windowOf('runtime')).rows),
    ]).toEqual([
      [
        ['alpha', 'alpha', 2],
        ['beta', 'beta', 0],
      ],
      [
        ['(no agent)', 'beta', 0],
        ['coder', 'alpha', 2],
      ],
      [
        ['claude-code', null, 2],
        ['codex', null, 0],
      ],
    ]);
  });

  test('groups by run, step and model from the session, its step and the priced model', async () => {
    const pick = (rows: readonly { key: string; project: string | null; runs: number }[]) =>
      rows.map((row) => [row.key, row.project, row.runs]);
    expect([
      pick((await windowOf('run')).rows),
      pick((await windowOf('step')).rows),
      pick((await windowOf('model')).rows),
    ]).toEqual([
      [
        [alpha.run, 'alpha', 1],
        [beta.run, 'beta', 1],
      ],
      [['plan', null, 2]],
      [['test-model', null, 2]],
    ]);
  });

  test('answers nothing to a member who sees no project', async () => {
    const lone = await contextOf('lone@example.com', {
      default_role: 'none',
      grants: [{ email: 'lone@example.com', role: 'viewer', project: 'gamma' }],
    });
    expect(await windowOf('day', lone)).toEqual({
      rows: [],
      count: 0,
      totalCents: 0,
      nextCursor: null,
    });
  });

  test('shows who sees every project the money caps, the spend of the UTC day and month, and whether new runs wait', async () => {
    await seedUsage(alpha, new Date().toISOString(), 30_000, 10);
    const capped = createUsage({
      database,
      spendCaps: { daily: microUsd.parse(30_000), monthly: undefined },
    });
    const query = routes.usage.input.parse({ from: '2026-01-01', to: '2026-01-02' });
    const answers = [await capped(query, admin), await capped(query, viewer)];
    const limits = answers.map((answer) =>
      answer.ok ? routes.usage.output.parse(answer.value).limits : 'failed',
    );
    expect(limits).toEqual([
      {
        daily: { capCents: 3, spentCents: 3 },
        monthly: { capCents: null, spentCents: 3 },
        held: true,
      },
      undefined,
    ]);
  });

  test('passes a database failure through', async () => {
    const query = routes.usage.input.parse({ from: '2026-01-01', to: '2026-01-02' });
    const answer = await createUsage({ database: unreachable, spendCaps: uncapped })(query, viewer);
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});
