import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { oweCardMove } from '../../src/feeds/moves';
import { seedProject, seedRun } from '../seed';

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
 * Seeds a project whose `findings` feed of the acme-scanner mount moves its cards through the states it names, and a run of that feed moved to another project that reads no feed of the mount.
 * @returns The run and its card.
 */
async function movedRun(): Promise<{ run: RunId; card: string }> {
  const home = await seedProject(database());
  const elsewhere = await seedProject(database());
  const statuses = { working: 'In Progress', done: 'Done' };
  await database()
    .insertInto('feeds')
    .values({
      project_id: home,
      extension: 'acme-scanner',
      name: 'findings',
      settings: jsonb({ workflow: 'card.to-pr', tracker: 'none', statuses }),
      poll_seconds: 60,
    })
    .execute();
  const run = await seedRun(database(), elsewhere);
  const card = `finding-${crypto.randomUUID()}`;
  const settings = { mode: 'feeder_team', feed: 'findings', feed_project: home, tracker: 'none' };
  await database()
    .updateTable('runs')
    .set({ ticket: card, settings: jsonb(settings) })
    .where('id', '=', run)
    .execute();
  return { run, card };
}

describe('a run moved to a project that reads no feed of its mount', () => {
  test("moves its card by the owning feed's states", async () => {
    const { run, card } = await movedRun();
    await transaction(database(), async (open) => {
      await oweCardMove(open, run, card, 'working');
      return ok(undefined);
    });
    const owed = await database()
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'desired'])
      .where('run_id', '=', run)
      .where('slot', '=', 'status')
      .executeTakeFirst();
    expect(owed).toMatchObject({ extension: 'acme-scanner', target: card });
    expect(owed?.desired).toContain('In Progress');
  });
});

/** The states the board's own feed names for each stage. */
const boardStatuses = {
  working: 'In Progress',
  review: 'In Review',
  waiting: 'Waiting',
  done: 'Done',
};

/**
 * Seeds a project whose `reviews` feed of the code mount reviews pull requests with its cards on the board, whose own feed names the board's states, and a team run of one review asked for by a member.
 * @param card The run's card on the board, and whether its pull request named it.
 * @param card.named Whether the pull request named the card, a person's own card.
 * @param card.tracker The tracker the reviews feed names.
 * @returns The run, its card, its project, and the email of the member who asked for it.
 */
async function reviewRun(card: { readonly named: boolean; readonly tracker?: string }) {
  const project = await seedProject(database());
  const tracker = card.tracker ?? 'board';
  const feeds = [
    { extension: 'code', name: 'reviews', settings: { workflow: 'pr.review', tracker } },
    {
      extension: 'board',
      name: 'cards',
      settings: { workflow: 'card.to-pr', tracker: 'board', statuses: boardStatuses },
    },
  ];
  for (const feed of feeds)
    await database()
      .insertInto('feeds')
      .values({ project_id: project, ...feed, settings: jsonb(feed.settings), poll_seconds: 60 })
      .execute();
  const email = `${crypto.randomUUID()}@example.com`;
  const member = await database()
    .insertInto('members')
    .values({ identity: `test:${email}`, email, display_name: 'Jane Doe' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const run = await seedRun(database(), project);
  const id = `card-${crypto.randomUUID()}`;
  const named = card.named ? { named: true, filed: { key: 'ACME-12', url: 'https://b/1' } } : {};
  const settings = { mode: 'feeder_team', feed: 'reviews', tracker, card: id, ...named };
  const input = { trust: 'team', item: { upstreamId: 'acme/web#12', request: 'head-a' } };
  await database()
    .updateTable('runs')
    .set({
      ticket: 'acme/web#12',
      settings: jsonb(settings),
      input: jsonb(input),
      requested_by: member.id,
    })
    .where('id', '=', run)
    .execute();
  return { run, card: id, project, email };
}

/**
 * Owes moves of a run's card, as its steps do.
 * @param run The run.
 * @param moves Each move's stage, or a stage with who the card goes to.
 * @returns The status the run owes last, if any.
 */
async function moveAll(run: RunId, moves: readonly string[]) {
  await transaction(database(), async (open) => {
    for (const move of moves) await oweCardMove(open, run, 'acme/web#12', move);
    return ok(undefined);
  });
  const owed = await database()
    .selectFrom('owed_writes')
    .select(['extension', 'target', 'desired'])
    .where('run_id', '=', run)
    .where('slot', '=', 'status')
    .execute();
  return owed.map((row) => ({
    ...row,
    desired: typeof row.desired === 'string' ? parsed(row.desired) : row.desired,
  }));
}

/**
 * Reads an owed status's desired value.
 * @param text The JSON text.
 * @returns The value.
 */
function parsed(text: string): unknown {
  return JSON.parse(text);
}

describe("a review run's card on the board", () => {
  test('moves a card the pull request named forward to working and review, never hands it over, and never takes it back to waiting or on to done', async () => {
    const { run, card } = await reviewRun({ named: true });
    const handing = JSON.stringify({ stage: 'working', assignee: 'requester' });
    const working = await moveAll(run, [handing]);
    expect(working).toMatchObject([{ extension: 'board', target: card }]);
    expect(working[0]?.desired).toMatchObject({ state: 'In Progress' });
    expect(working[0]?.desired).not.toHaveProperty('assignee');
    const owed = await moveAll(run, [
      'review',
      JSON.stringify({ stage: 'waiting', assignee: 'requester-or-nobody' }),
      'done',
    ]);
    expect(owed).toHaveLength(1);
    expect(owed[0]?.desired).toMatchObject({ state: 'In Review' });
    expect(owed[0]?.desired).not.toHaveProperty('assignee');
  });

  test('leaves the status of a card the pull request named to the run the card itself started, while that run is live', async () => {
    const { run, card, project } = await reviewRun({ named: true });
    const own = await seedRun(database(), project);
    await database().updateTable('runs').set({ ticket: card }).where('id', '=', own).execute();
    expect(await moveAll(run, ['working', 'review'])).toEqual([]);
  });

  test('hands a card it filed to the member who asked when it waits, and takes it back from review to working on a new review', async () => {
    const { run, email } = await reviewRun({ named: false });
    const waiting = await moveAll(run, [
      JSON.stringify({ stage: 'waiting', assignee: 'requester' }),
    ]);
    expect(waiting[0]?.desired).toMatchObject({ state: 'Waiting', assignee: `person:${email}` });
    const working = await moveAll(run, ['working']);
    expect(working[0]?.desired).toMatchObject({ state: 'In Progress', ahead: ['Done'] });
    expect(working[0]?.desired).toMatchObject({ behind: ['Waiting', 'In Review'] });
  });

  test('moves nothing for a review whose feed writes back to its own mount and names no states', async () => {
    const { run } = await reviewRun({ named: false, tracker: 'code' });
    await database()
      .updateTable('runs')
      .set({ settings: jsonb({ mode: 'feeder_team', feed: 'reviews', tracker: 'code' }) })
      .where('id', '=', run)
      .execute();
    expect(await moveAll(run, ['working', 'review', 'waiting', 'done'])).toEqual([]);
  });
});
