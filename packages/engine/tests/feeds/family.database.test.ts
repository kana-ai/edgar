import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type ProjectId, type RunId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { familyRuns, ofCards } from '../../src/feeds/family';
import { markReplay, seedProject, seedRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * Seeds a run of card ENG-1 under a trigger key, retrying a run when one is named.
 * @param project The project.
 * @param trigger The trigger key.
 * @param retryOf The run it retries, if any.
 * @returns The run id.
 */
async function cardRun(project: ProjectId, trigger: string, retryOf?: RunId): Promise<RunId> {
  const run = await seedRun(database(), project, trigger);
  await database()
    .updateTable('runs')
    .set({
      ticket: 'ENG-1',
      retry_of: retryOf ?? null,
      retry_from_stage: retryOf === undefined ? null : 0,
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Seeds card ENG-1's first run and its retry, a replay of the first run, a retry of the replay, and a retry of a replay the purge deleted, which keeps its trigger key and loses its link.
 * @returns The project and the runs.
 */
async function seedCard() {
  const project = await seedProject(database());
  const first = await cardRun(project, 'linear:ENG-1');
  const retry = await cardRun(project, `retry:${first}:0:0`, first);
  const replay = await cardRun(project, `replay:${first}:1`);
  const replayRetry = await cardRun(project, `retry:${replay}:0:0`, replay);
  const orphan = await cardRun(project, `retry:${crypto.randomUUID()}:0:0`);
  for (const run of [replay, replayRetry, orphan]) await markReplay(database(), run, first);
  return { project, first, retry };
}

describe('the family of a card', () => {
  test("leaves out every replay of the card, a retry of one and one the purge cut off, so none holds or ends the card's real runs", async () => {
    const { project, first, retry } = await seedCard();
    const read = await transaction(database(), async (open) =>
      ok(await familyRuns(open, { key: 'linear:ENG-1', ticket: 'ENG-1' }, project)),
    );
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.map((run) => run.id).toSorted()).toEqual([first, retry].toSorted());
  });

  test("matches only the card's real runs and their retries as runs of the mount's cards, never a retry of a replay", async () => {
    const { project, first, retry } = await seedCard();
    const rows = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .where(ofCards('linear'))
      .execute();
    expect(rows.map((row) => row.id).toSorted()).toEqual([first, retry].toSorted());
  });
});
