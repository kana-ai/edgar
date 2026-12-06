import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fingerprint, incidentMarker, sourceMarker, type ProjectId, type RunId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { failureLog } from '../../src/feeds/failures';
import { markReplay, seedProject, seedRun, seedStep } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeEach made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeEach did not run');
  return fresh.current.database;
}

/** Each test gets its own database: the failure log reads every project's runs, so one test's failures would show in the other's log. */
beforeEach(async () => {
  fresh.current = await freshDatabase();
});

afterEach(async () => {
  await fresh.current?.drop();
});

/**
 * Seeds a run that failed some seconds ago.
 * @param project The project.
 * @param facts The trigger key, ticket, failure kind, code and retry state, and how many seconds ago it ended.
 * @returns The run id.
 */
async function failedRun(
  project: ProjectId,
  facts: {
    readonly trigger?: string;
    readonly ticket?: string;
    readonly kind?: string;
    readonly code: string;
    readonly retry?: string;
    readonly ago: number;
  },
): Promise<RunId> {
  const run = await seedRun(database(), project, facts.trigger);
  const failure = {
    code: facts.code,
    kind: facts.kind ?? 'internal',
    message: 'it broke',
    retry: facts.retry ?? null,
    progress: null,
  };
  await database()
    .updateTable('runs')
    .set({
      status: 'failed',
      ticket: facts.ticket ?? null,
      failure: jsonb(failure),
      finished_at: sql<Date>`now() - make_interval(secs => ${facts.ago})`,
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Seeds a feed of a mount holding one item.
 * @param project The project.
 * @param mount The feed's mount.
 * @param upstream The item's upstream id.
 * @param body The item's body.
 * @returns Once both rows exist.
 */
async function feedItem(
  project: ProjectId,
  mount: string,
  upstream: string,
  body = 'incident',
): Promise<void> {
  const feed = await database()
    .insertInto('feeds')
    .values({
      project_id: project,
      extension: mount,
      name: mount,
      settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
      poll_seconds: 60,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('feed_items')
    .values({
      feed_id: feed.id,
      upstream_id: upstream,
      upstream_version: '2026-11-28T05:00:00.000Z',
      author_id: 'logs:edgar-self',
      trust: 'team',
      title: 'incident',
      body,
    })
    .execute();
}

const signal = new AbortController().signal;

describe('failureLog', () => {
  test("never reads a replay's failure, which is no fault a card met", async () => {
    const project = await seedProject(database());
    const real = await failedRun(project, { code: 'error_workflow_bug', ago: 300 });
    const replay = await failedRun(project, { code: 'error_workflow_bug', ago: 200 });
    await markReplay(database(), replay, real);
    const read = await failureLog(database(), 'edgar-self').read({
      since: '2000-01-01T00:00:00.000Z',
      limit: 100,
      maxBytes: 1024,
      signal,
    });
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.entries.map((entry) => entry.labels['run'])).toEqual([real]);
  });

  test('reads settled bug-class failures by step and code, and never the runs its own feeds started', async () => {
    const project = await seedProject(database());
    const stepped = await failedRun(project, {
      trigger: 'linear:ENG-1',
      code: 'error_github_unexpected',
      ago: 600,
    });
    await seedStep(database(), {
      run_id: stepped,
      name: 'prepare',
      kind: 'local',
      status: 'failed',
      finished_at: new Date(),
    });
    await failedRun(project, { code: 'error_github_unavailable', kind: 'unavailable', ago: 500 });
    await failedRun(project, {
      trigger: 'edgar-self:abcd-1',
      ticket: 'abcd-1',
      code: 'error_loop',
      ago: 400,
    });
    await failedRun(project, { ticket: 'abcd-1', code: 'error_loop_retry', ago: 300 });
    await feedItem(project, 'edgar-self', 'abcd-1');
    const later = await failedRun(project, { code: 'error_workflow_bug', ago: 200 });
    const unread = await failedRun(project, {
      code: 'error_step_input_invalid',
      kind: 'invalid',
      ago: 100,
    });
    const reply = await failedRun(project, {
      code: 'error_flow_answer_invalid',
      kind: 'invalid',
      ago: 90,
    });
    await failedRun(project, { code: 'error_too_fresh', ago: 5 });
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const first = await source.read({ since, limit: 1, maxBytes: 1024, signal });
    if (!first.ok) throw new Error(first.error.code);
    expect(first.value.complete).toBe(false);
    const second = await source.read({
      cursor: first.value.cursor,
      limit: 100,
      maxBytes: 1024,
      signal,
    });
    if (!second.ok) throw new Error(second.error.code);
    const lines = [...first.value.entries, ...second.value.entries].map((entry) => [
      entry.service,
      entry.text.split('\n')[0],
      entry.labels['run'],
    ]);
    expect(lines).toEqual([
      ['test.flow/prepare', 'error_github_unexpected', stepped],
      ['test.flow/run', 'error_workflow_bug', later],
      ['test.flow/run', 'error_step_input_invalid', unread],
      ['test.flow/run', 'error_flow_answer_invalid', reply],
    ]);
    expect(second.value.complete).toBe(true);
    expect([...first.value.gaps, ...second.value.gaps]).toEqual([]);
    const again = await source.read({
      cursor: second.value.cursor,
      limit: 100,
      maxBytes: 1024,
      signal,
    });
    expect(again.ok && again.value.entries).toEqual([]);
  });

  test("never reads a run its mount started in a project whose items another project's feed stored", async () => {
    const lead = await seedProject(database());
    const routed = await seedProject(database());
    await failedRun(routed, {
      trigger: 'edgar-self:abcd-2',
      ticket: 'abcd-2',
      code: 'error_loop',
      ago: 400,
    });
    await feedItem(lead, 'edgar-self', 'abcd-2');
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries).toEqual([]);
  });

  test("files nothing for a fault raised while a run worked on the mount's own fault ticket", async () => {
    const project = await seedProject(database());
    await failedRun(project, { ticket: 'card-own', code: 'error_workflow_bug', ago: 300 });
    const other = await failedRun(project, {
      ticket: 'card-other',
      code: 'error_workflow_bug',
      ago: 200,
    });
    const own = `Seen 3 times.\n\n${sourceMarker('edgar-self')}\n${incidentMarker('0123456789abcdef')}`;
    await feedItem(project, 'linear', 'card-own', own);
    await feedItem(project, 'tracker', 'card-other', `${sourceMarker('logs')}`);
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries.map((entry) => entry.labels['run'])).toEqual([other]);
  });

  test("files nothing for a fault raised while a run worked on a ticket the mount's findings filed, known by its record with no marker, and still reads another source's ticket", async () => {
    const project = await seedProject(database());
    await failedRun(project, { ticket: 'card-recorded', code: 'error_workflow_bug', ago: 300 });
    const other = await failedRun(project, {
      ticket: 'card-logs',
      code: 'error_workflow_bug',
      ago: 200,
    });
    await database()
      .insertInto('filed_cards')
      .values([
        {
          tracker: 'linear',
          card: 'card-recorded',
          source: 'edgar-self',
          fingerprint: '0123456789abcdef',
        },
        { tracker: 'linear', card: 'card-logs', source: 'logs', fingerprint: 'fedcba9876543210' },
      ])
      .execute();
    await feedItem(project, 'linear', 'card-recorded', 'A person handed this ticket to EDGAR.');
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries.map((entry) => entry.labels['run'])).toEqual([other]);
  });

  test("labels a line with the keys of the tickets the mount's findings filed for its incident, so a register of known decisions can name one by its key", async () => {
    const project = await seedProject(database());
    await failedRun(project, { code: 'error_workflow_bug', ago: 300 });
    const source = failureLog(database(), 'edgar-self');
    const query = { since: '2000-01-01T00:00:00.000Z', limit: 100, maxBytes: 1024, signal };
    const first = await source.read(query);
    if (!first.ok || first.value.entries[0] === undefined) throw new Error('no line was read');
    const print = fingerprint(first.value.entries[0]);
    await database()
      .insertInto('filed_cards')
      .values([
        {
          tracker: 'linear',
          card: 'card-1',
          source: 'edgar-self',
          fingerprint: print,
          key: 'ENG-7',
        },
        {
          tracker: 'linear',
          card: 'card-2',
          source: 'edgar-self',
          fingerprint: print,
          key: 'ENG-12',
        },
        { tracker: 'linear', card: 'card-3', source: 'logs', fingerprint: print, key: 'ENG-30' },
        { tracker: 'linear', card: 'card-4', source: 'edgar-self', fingerprint: print },
      ])
      .execute();
    const again = await source.read(query);
    expect(first.value.entries[0].labels['cards']).toBeUndefined();
    expect(
      again.ok && again.value.entries.map((entry) => entry.labels['cards']?.split(' ').toSorted()),
    ).toEqual([['ENG-12', 'ENG-7']]);
  });

  test("never reads the mount's own window runs, so a tracker that cannot file never files about itself", async () => {
    const project = await seedProject(database());
    const own = await failedRun(project, { code: 'error_workflow_bug', ago: 300 });
    const window = { tracker: 'cards', since: '2026-11-28T04:45:00.000Z' };
    await database()
      .updateTable('runs')
      .set({ input: jsonb({ source: 'edgar-self', ...window, until: '2026-11-28T05:00:00.000Z' }) })
      .where('id', '=', own)
      .execute();
    const other = await failedRun(project, { code: 'error_workflow_bug', ago: 200 });
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries.map((entry) => entry.labels['run'])).toEqual([other]);
  });

  test("reads a run's fault again once its card's latest version no longer carries the marker", async () => {
    const project = await seedProject(database());
    const edited = await failedRun(project, { ticket: 'card-edited', code: 'error_bug', ago: 300 });
    await feedItem(project, 'linear', 'card-edited', sourceMarker('edgar-self'));
    const first = await database()
      .selectFrom('feed_items')
      .select('feed_id')
      .where('upstream_id', '=', 'card-edited')
      .executeTakeFirstOrThrow();
    await database()
      .insertInto('feed_items')
      .values({
        feed_id: first.feed_id,
        upstream_id: 'card-edited',
        upstream_version: '2026-11-28T06:00:00.000Z',
        author_id: 'person',
        trust: 'team',
        title: 'incident',
        body: 'A person rewrote this card.',
        received_at: sql<Date>`now() + interval '1 minute'`,
      })
      .execute();
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries.map((entry) => entry.labels['run'])).toEqual([edited]);
  });

  test('reads a vendor fault once its retries ran out, never while a retry may clear it', async () => {
    const project = await seedProject(database());
    const fault = { code: 'error_github_unavailable', kind: 'unavailable' };
    await failedRun(project, { ...fault, retry: 'temporary', ago: 300 });
    const spent = await failedRun(project, { ...fault, retry: 'exhausted', ago: 200 });
    const source = failureLog(database(), 'edgar-self');
    const since = '2000-01-01T00:00:00.000Z';
    const read = await source.read({ since, limit: 100, maxBytes: 1024, signal });
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.entries.map((entry) => entry.labels['run'])).toEqual([spent]);
    expect(read.value.gaps).toEqual([]);
  });

  test('starts a new feed at the newest settled failure, so old failures raise nothing', async () => {
    const project = await seedProject(database());
    await failedRun(project, { code: 'error_old_bug', ago: 900 });
    const source = failureLog(database(), 'edgar-self');
    const result = await source.read({ cursor: null, limit: 100, maxBytes: 1024, signal });
    expect(result.ok && result.value.entries).toEqual([]);
  });
});
