import { localScope } from '@edgar/access';
import { memberId, writePromptLimit } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { createWrite, createWriting, documentPin } from '../../src/handlers/writings';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const web = await seedProject(database, 'web');
const attic = await seedProject(database, 'attic');
await database
  .updateTable('projects')
  .set({ archived_at: sql<Date>`now()` })
  .where('id', '=', attic)
  .execute();

const access: Parameters<typeof contextOf>[1] = {
  default_role: 'none',
  grants: [
    { email: 'ada@example.com', role: 'operator', project: 'web' },
    { email: 'vic@example.com', role: 'viewer', project: 'web' },
    { email: 'amy@example.com', role: 'admin' },
  ],
};
/**
 * Stores a member and opens their scope the way the pipeline does.
 * @param email The member's email.
 * @returns The scope.
 */
async function signedIn(email: string) {
  const row = await database
    .insertInto('members')
    .values({ identity: `iap:${email}`, email, display_name: email })
    .returning('id')
    .executeTakeFirstOrThrow();
  return (await contextOf(email, access, memberId.parse(row.id))).scope;
}

const ada = await signedIn('ada@example.com');
const vic = await signedIn('vic@example.com');
const amy = await signedIn('amy@example.com');

const write = createWrite({ database, release: 'test' });
const writing = createWriting({ database });
const order = { project: 'web', key: 'v2.4', title: 'Release notes 2.4', prompt: 'Write them.' };

describe('the writing ports', () => {
  test('start one document.write run per mount and key, by slug or id', async () => {
    const first = await write('releases', ada, order);
    const again = await write('releases', ada, { ...order, project: web });
    const other = await write('changelog', ada, order);
    expect(first.ok && first.value.started).toBe(true);
    expect(again.ok && !again.value.started && again.value.runId).toBe(
      first.ok && first.value.runId,
    );
    expect(other.ok && other.value.started).toBe(true);
    const row = await database
      .selectFrom('runs')
      .select(['workflow', 'workflow_fingerprint', 'trigger_key', 'settings', 'input'])
      .where('id', '=', first.ok ? first.value.runId : '')
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      workflow: documentPin.name,
      workflow_fingerprint: documentPin.fingerprint,
      trigger_key: 'x:releases:v2.4',
      settings: { mount: 'releases' },
      input: { prompt: 'Write them.' },
    });
  });

  test('refuse a viewer, a project not live and a project not visible', async () => {
    const viewer = await write('releases', vic, order);
    expect(!viewer.ok && viewer.error.code).toBe('error_write_denied');
    const archived = await write('releases', amy, { ...order, project: 'attic' });
    expect(!archived.ok && archived.error.code).toBe('error_project_not_found');
    const unknown = await write('releases', ada, { ...order, project: 'billing' });
    expect(!unknown.ok && unknown.error.code).toBe('error_project_not_found');
  });

  test('keep the writer variant an order names, and refuse a name that is not a writer', async () => {
    const started = await write('releases', ada, { ...order, key: 'opus', agent: 'writer-opus' });
    const row = await database
      .selectFrom('runs')
      .select('input')
      .where('id', '=', started.ok ? started.value.runId : '')
      .executeTakeFirstOrThrow();
    expect(row.input).toEqual({ prompt: 'Write them.', agent: 'writer-opus' });
    const other = await write('releases', ada, { ...order, key: 'shell', agent: 'deployer' });
    expect(!other.ok && other.error.code).toBe('error_write_agent_invalid');
  });

  test('refuse a prompt over the limit before any run starts, and take one at the limit', async () => {
    const long = await write('releases', ada, {
      ...order,
      key: 'long',
      prompt: `  ${'x'.repeat(writePromptLimit + 1)}  `,
    });
    expect(!long.ok && long.error.code).toBe('error_write_prompt_too_long');
    const refused = await database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', '=', 'x:releases:long')
      .executeTakeFirst();
    expect(refused).toBeUndefined();
    const full = await write('releases', ada, {
      ...order,
      key: 'full',
      prompt: `  ${'x'.repeat(writePromptLimit)}  `,
    });
    expect(full.ok && full.value.started).toBe(true);
  });

  test('cap a writing run at the writing cap, in micro-dollars', async () => {
    const capped = createWrite({ database, release: 'test', writeUsd: 50 });
    const started = await capped('releases', ada, { ...order, key: 'capped' });
    const row = await database
      .selectFrom('runs')
      .select('budget_micro_usd')
      .where('id', '=', started.ok ? started.value.runId : '')
      .executeTakeFirstOrThrow();
    expect(Number(row.budget_micro_usd)).toBe(50_000_000);
  });

  test('let the local principal start one, requested by nobody', async () => {
    const started = await write('releases', localScope(), { ...order, key: 'local' });
    const row = await database
      .selectFrom('runs')
      .select('requested_by')
      .where('id', '=', started.ok ? started.value.runId : '')
      .executeTakeFirstOrThrow();
    expect(row.requested_by).toBeNull();
  });

  test('read a writing run of the mount: the text once written, the cost only for an Admin', async () => {
    const run = await database
      .insertInto('runs')
      .values({
        project_id: web,
        workflow: documentPin.name,
        workflow_fingerprint: documentPin.fingerprint,
        release: 'test',
        trigger_key: 'x:releases:read',
        title: 'Notes',
        status: 'succeeded',
        budget_micro_usd: 5_000_000,
        spent_micro_usd: 1_239_999,
        deadline_at: new Date(Date.now() + 86_400_000),
        finished_at: new Date('2026-12-01T10:00:00Z'),
        settings: jsonb({ mount: 'releases' }),
        input: jsonb({ prompt: 'Write them.' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const runId = run.id;
    await database
      .insertInto('steps')
      .values({
        run_id: runId,
        name: 'written',
        seq: 4,
        stage: 1,
        kind: 'local',
        display: 'hidden',
        status: 'succeeded',
        max_attempts: 1,
        output: jsonb({ text: '# Notes' }),
        finished_at: new Date('2026-12-01T10:00:00Z'),
      })
      .execute();
    const operator = await writing('releases', ada, runId);
    const admin = await writing('releases', amy, runId);
    expect(operator.ok && operator.value).toMatchObject({
      runId,
      state: 'succeeded',
      costCents: null,
      text: '# Notes',
      failure: null,
      finishedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(admin.ok && admin.value.costCents).toBe(123);
  });

  test("refuse another mount's run, a run of another workflow, and an id that is not one", async () => {
    const started = await write('releases', ada, { ...order, key: 'mine' });
    const runId = started.ok ? started.value.runId : '';
    const other = await writing('changelog', ada, runId);
    expect(!other.ok && other.error.code).toBe('error_writing_not_found');
    const card = await seedRun(database, web);
    const flow = await writing('releases', ada, card);
    expect(!flow.ok && flow.error.code).toBe('error_writing_not_found');
    const bad = await writing('releases', ada, 'not-a-run');
    expect(!bad.ok && bad.error.code).toBe('error_writing_not_found');
  });

  test('refuse a run in a project the caller cannot see', async () => {
    const started = await write('releases', amy, { ...order, key: 'hidden' });
    const outsider = (
      await contextOf('out@example.com', {
        default_role: 'none',
        grants: [{ email: 'out@example.com', role: 'viewer', project: 'attic' }],
      })
    ).scope;
    const read = await writing('releases', outsider, started.ok ? started.value.runId : '');
    expect(!read.ok && read.error.code).toBe('error_writing_not_found');
  });
});
