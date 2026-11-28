import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, runStatement } from '../../src/harness';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();

const run = await database
  .insertInto('runs')
  .values({
    project_id: project.id,
    workflow: 'card.to-pr',
    workflow_fingerprint: 'f',
    release: 'r1',
    trigger_key: 'card-1',
    title: 'A run',
    budget_micro_usd: 5_000_000,
    deadline_at: new Date(Date.now() + 3_600_000),
    settings: jsonb({}),
    input: jsonb({}),
  })
  .returning('id')
  .executeTakeFirstOrThrow();

const options = jsonb([
  { optionId: 'one_more_round', label: 'One more round' },
  { optionId: 'stop', label: 'Stop' },
]);

await database
  .insertInto('questions')
  .values({ run_id: run.id, wait_step: 'park', prompt: 'Keep going?', options })
  .execute();

const refusals = [
  [
    'questions_prompt_check',
    'error_database_check_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options) VALUES (${run.id}, 'park', '', '[]')`,
  ],
  [
    'questions_options_check',
    'error_database_check_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options) VALUES (${run.id}, 'park', 'Go?', '{}')`,
  ],
  [
    'questions_options_check',
    'error_database_check_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options) VALUES (${run.id}, 'park', 'Go?', '[1,2,3,4,5,6]')`,
  ],
  [
    'questions_recommendation_check',
    'error_database_check_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options, recommendation) VALUES (${run.id}, 'park', 'Go?', '[]', '')`,
  ],
  [
    'questions_wait_step_check',
    'error_database_check_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options) VALUES (${run.id}, '', 'Go?', '[]')`,
  ],
  [
    'questions_run_fkey',
    'error_database_foreign_key_violation',
    sql`INSERT INTO questions (run_id, wait_step, prompt, options) VALUES ('019ac8a0-0000-7000-8000-0000000000ff', 'park', 'Go?', '[]')`,
  ],
] as const;

describe('the questions table', () => {
  test.each(refusals)('refuses a bad row by %s (%s)', async (constraint, code, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code, constraint },
    });
  });

  test('keeps the question a run asked before its wait', async () => {
    const rows = await database
      .selectFrom('questions')
      .select(['wait_step', 'prompt', 'options', 'recommendation'])
      .where('run_id', '=', run.id)
      .execute();
    expect(rows).toEqual([
      {
        wait_step: 'park',
        prompt: 'Keep going?',
        options: [
          { optionId: 'one_more_round', label: 'One more round' },
          { optionId: 'stop', label: 'Stop' },
        ],
        recommendation: null,
      },
    ]);
  });
});
