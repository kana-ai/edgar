import { afterAll, describe, expect, test } from 'bun:test';
import type { RunInput } from '@edgar/extension-workflows';
import { ok, runId, upstreamId, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { allowCard, pauseWork, resumeWork, type LocalContext } from '@edgar/engine';
import { movableOf, moveOf } from '../../src/cards/move';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const settings = {
  mode: 'feeder_team',
  feed: 'findings',
  tracker: 'board',
  card: 'card-9',
  source: 'scanner',
};

/**
 * Seeds a project with one feed.
 * @param mount The mount the feed reads.
 * @param feed The feed's settings besides the card workflow and the board, a team feed when left out.
 * @param columns The feed's status.
 * @returns The project's id and slug.
 */
async function projectWith(
  mount: string,
  feed: Readonly<Record<string, string | readonly string[]>> = { trust: 'team' },
  columns: { readonly status?: 'active' | 'paused' } = {},
) {
  const slug = `p-${crypto.randomUUID().slice(0, 8)}`;
  const id = await seedProject(fresh.database, slug);
  const row = await fresh.database
    .insertInto('feeds')
    .values({
      project_id: id,
      extension: mount,
      name: `findings-${slug}`,
      settings: jsonb({ workflow: 'card.flow', tracker: 'board', ...feed }),
      poll_seconds: 60,
      ...columns,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id, slug, feed: row.id };
}

/**
 * Seeds a project whose feed found a finding, with the finding's run and stored item, after archiving the projects earlier tests made, since every project of the workspace can take a finding.
 * @param kept The run's settings that differ from a machine finding's.
 * @param key The run's trigger key, the finding's own when left out.
 * @returns The mount and the run.
 */
async function found(kept: Readonly<Record<string, string | null>> = {}, key?: string) {
  await fresh.database
    .updateTable('projects')
    .set({ archived_at: sql<Date>`now()` })
    .where('archived_at', 'is', null)
    .execute();
  const mount = `mount-${crypto.randomUUID().slice(0, 8)}`;
  const from = await projectWith(mount);
  const run = await seedRun(fresh.database, from.id, {
    ticket: 'finding-1',
    title: 'A finding',
    trigger_key: key ?? `${mount}:finding-1`,
  });
  await fresh.database
    .updateTable('runs')
    .set({ settings: jsonb({ ...settings, feed: `findings-${from.slug}`, ...kept }) })
    .where('id', '=', run)
    .execute();
  await fresh.database
    .insertInto('feed_items')
    .values({
      feed_id: from.feed,
      upstream_id: 'finding-1',
      upstream_version: '1',
      author_id: 'scanner',
      trust: 'team',
      title: 'A finding',
      body: '',
      run_id: run,
    })
    .execute();
  return { mount, from, run: runId.parse(run) };
}

/**
 * The input of the moved run.
 * @param run The run that moves the finding.
 * @returns The input.
 */
function inputOf(run: RunId): RunInput {
  return {
    trust: 'team',
    item: {
      upstreamId: upstreamId.parse('finding-1'),
      version: '1',
      authorId: 'scanner',
      title: 'A finding',
      body: '',
      labels: [],
      url: 'https://example.com/findings/1',
      state: 'open',
    },
    riders: [],
    base: null,
    moved: { of: run, repository: 'octo/web', reason: 'The image is built elsewhere.', hops: 1 },
  };
}

/**
 * Runs a port in a step of a run.
 * @param run The run.
 * @param call The port call.
 * @returns What the port answered.
 */
async function inStep<T>(run: RunId, call: (context: LocalContext) => Promise<T>): Promise<T> {
  const answered = await transaction(fresh.database, async (open) =>
    ok(await call({ runId: run, step: 'triaged', transaction: open })),
  );
  if (!answered.ok) throw new Error('the transaction failed', { cause: answered.error });
  return answered.value;
}

/**
 * The projects a run's finding can be moved to.
 * @param run The run.
 * @returns Their names.
 */
async function places(run: RunId): Promise<readonly string[]> {
  return inStep(run, movableOf());
}

describe('movable', () => {
  test('lists another project whose active team feed reads the same mount for the same workflow and tracker, and leaves out one whose feed of the mount refuses it', async () => {
    const { mount, run } = await found();
    const to = await projectWith(mount);
    await projectWith(mount, {});
    await projectWith(mount, { trust: 'unknown' });
    await projectWith(mount, { trust: 'team', workflow: 'other.flow' });
    await projectWith(mount, { trust: 'team', tracker: 'none' });
    await projectWith(mount, undefined, { status: 'paused' });
    const gone = await projectWith(mount);
    await fresh.database
      .updateTable('projects')
      .set({ archived_at: sql<Date>`now()` })
      .where('id', '=', gone.id)
      .execute();
    expect(await places(run)).toEqual([to.slug]);
  });

  test('lists a project that reads no feed of the mount, or only an archived one, since the code may live there', async () => {
    const { mount, run } = await found();
    const other = await projectWith(`${mount}-other`);
    const unread = await projectWith(mount);
    await fresh.database
      .updateTable('feeds')
      .set((row) => ({ archived_at: row.ref('created_at') }))
      .where('id', '=', unread.feed)
      .execute();
    expect([...(await places(run))].sort()).toEqual([other.slug, unread.slug].sort());
  });

  test('leaves out a project that already ran the finding', async () => {
    const { mount, run } = await found();
    const to = await projectWith(mount);
    await seedRun(fresh.database, to.id, {
      ticket: 'finding-1',
      trigger_key: `${mount}:finding-1`,
    });
    expect(await places(run)).toEqual([]);
  });

  test('lists no place once the finding has been in as many other projects as moves allow, so a new version starts no fresh count', async () => {
    const { mount, run } = await found();
    const free = await projectWith(mount);
    const ranIn = async () => {
      const project = await projectWith(mount);
      await seedRun(fresh.database, project.id, {
        ticket: 'finding-1',
        trigger_key: `${mount}:finding-1`,
      });
    };
    await ranIn();
    await ranIn();
    expect(await places(run)).toEqual([free.slug]);
    await ranIn();
    expect(await places(run)).toEqual([]);
    const moving = { project: free.slug, input: inputOf(run) };
    expect(await inStep(run, (context) => moveOf()(context, moving))).toEqual(ok(false));
  });

  test("lists for a team member's card every project whose feed of the same mount trusts its author, so a card filed in the wrong project is moved, never asked about", async () => {
    const { mount, run } = await found({ source: null });
    await fresh.database
      .updateTable('runs')
      .set((row) => ({
        settings: sql`${row.ref('settings')} || ${jsonb({ intake: { author: { id: 'person-42', email: 'p@example.com' }, assigned: true } })}`,
      }))
      .where('id', '=', run)
      .execute();
    const open = await projectWith(mount, {});
    const named = await projectWith(mount, { team_authors: ['person-4'] });
    await projectWith(mount, { team_authors: ['someone-else'] });
    const team = await projectWith(mount);
    expect([...(await places(run))].sort()).toEqual([open.slug, named.slug, team.slug].sort());
  });

  test('lists only team feeds for a machine finding, whose author no feed names', async () => {
    const { mount, run } = await found();
    await projectWith(mount, {});
    const team = await projectWith(mount);
    expect(await places(run)).toEqual([team.slug]);
  });

  test.each([
    ["an outside author's item", { mode: 'feeder_outside' }, undefined],
    ['a batch', { batch: 'dependencies' }, undefined],
    ['a run the finding did not start itself, and that retries none it started', {}, 'retry:1'],
  ])('lists nothing for %s', async (_name, kept, key) => {
    const { mount, run } = await found(kept, key);
    await projectWith(mount);
    expect(await places(run)).toEqual([]);
  });
});

/**
 * Seeds a retry of a run, as a retry from the run's page makes it: its own key, the same card and settings, and what it retries.
 * @param of The run it retries.
 * @returns The retry.
 */
async function retryOf(of: RunId): Promise<RunId> {
  const parent = await fresh.database
    .selectFrom('runs')
    .select(['project_id', 'settings'])
    .where('id', '=', of)
    .executeTakeFirstOrThrow();
  const run = await seedRun(fresh.database, parent.project_id, {
    ticket: 'finding-1',
    title: 'A finding',
    trigger_key: `retry:${crypto.randomUUID()}`,
  });
  await fresh.database
    .updateTable('runs')
    .set({ settings: jsonb(parent.settings), retry_of: of, retry_from_stage: 1 })
    .where('id', '=', run)
    .execute();
  return runId.parse(run);
}

describe('a retry', () => {
  test('lists the places of the run the finding started, through earlier retries, and moves the finding there with its item', async () => {
    const { mount, from, run } = await found();
    const to = await projectWith(mount);
    const retry = await retryOf(await retryOf(run));
    expect(await places(retry)).toEqual([to.slug]);
    const started = await inStep(retry, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(retry) }),
    );
    expect(started).toEqual(ok(true));
    const moved = await fresh.database
      .selectFrom('runs')
      .select(['id', 'trigger_key'])
      .where('project_id', '=', to.id)
      .executeTakeFirstOrThrow();
    expect(moved.trigger_key).toBe(`${mount}:finding-1`);
    const item = await fresh.database
      .selectFrom('feed_items')
      .select('run_id')
      .where('feed_id', '=', from.feed)
      .executeTakeFirstOrThrow();
    expect(item.run_id).toBe(moved.id);
  });
});

describe('a replay', () => {
  test('lists no place and refuses to move, starting no run in the other project', async () => {
    const { mount, run } = await found({ replay: crypto.randomUUID() });
    const to = await projectWith(mount);
    expect(await places(run)).toEqual([]);
    const started = await inStep(run, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(run) }),
    );
    expect(started).toMatchObject({ ok: false, error: { code: 'error_replay_not_movable' } });
    const runs = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', to.id)
      .execute();
    expect(runs).toEqual([]);
  });
});

describe('move', () => {
  test("starts one run in the other project, on its own feed and the finding's card, and hands it the finding", async () => {
    const { mount, run } = await found();
    const to = await projectWith(mount);
    const started = await inStep(run, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(run) }),
    );
    expect(started).toEqual(ok(true));
    const runs = await fresh.database
      .selectFrom('runs')
      .select(['id', 'trigger_key', 'ticket', 'title', 'workflow', 'settings', 'input'])
      .where('project_id', '=', to.id)
      .execute();
    expect(runs).toMatchObject([
      {
        trigger_key: `${mount}:finding-1`,
        ticket: 'finding-1',
        title: 'A finding',
        workflow: 'card.flow',
        settings: { ...settings, feed: `findings-${to.slug}` },
        input: { trust: 'team', moved: { of: run } },
      },
    ]);
    const items = await fresh.database
      .selectFrom('feed_items')
      .select('run_id')
      .where('upstream_id', '=', 'finding-1')
      .where('run_id', 'in', [run, ...runs.map((row) => row.id)])
      .execute();
    expect(items.map((item) => item.run_id)).toEqual(runs.map((row) => row.id));
  });

  test('starts nothing in a project the finding cannot go to, or a second time', async () => {
    const { mount, run } = await found();
    const to = await projectWith(mount);
    const elsewhere = await projectWith(mount, { trust: 'unknown' });
    const move = async (project: string) =>
      inStep(run, async (context) => moveOf()(context, { project, input: inputOf(run) }));
    expect(await move(elsewhere.slug)).toEqual(ok(false));
    expect(await move('unknown')).toEqual(ok(false));
    expect(await move(to.slug)).toEqual(ok(true));
    expect(await move(to.slug)).toEqual(ok(false));
  });
});

describe('a move to a project that reads no feed of the mount', () => {
  test("starts the run there under the finding's own feed, named with the project that owns it, and hands it the finding", async () => {
    const { mount, from, run } = await found();
    const to = await projectWith(`${mount}-other`);
    const started = await inStep(run, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(run) }),
    );
    expect(started).toEqual(ok(true));
    const moved = await fresh.database
      .selectFrom('runs')
      .select(['id', 'trigger_key', 'settings'])
      .where('project_id', '=', to.id)
      .executeTakeFirstOrThrow();
    expect(moved).toMatchObject({
      trigger_key: `${mount}:finding-1`,
      settings: { ...settings, feed: `findings-${from.slug}`, feed_project: from.id },
    });
    const item = await fresh.database
      .selectFrom('feed_items')
      .select('run_id')
      .where('feed_id', '=', from.feed)
      .executeTakeFirstOrThrow();
    expect(item.run_id).toBe(moved.id);
  });

  test('moves on from there to a project with its own feed of the mount, which then owns the run', async () => {
    const { mount, run } = await found();
    const away = await projectWith(`${mount}-other`);
    const first = await inStep(run, async (context) =>
      moveOf()(context, { project: away.slug, input: inputOf(run) }),
    );
    const moved = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', away.id)
      .executeTakeFirstOrThrow();
    const to = await projectWith(mount);
    const again = runId.parse(moved.id);
    expect(await places(again)).toEqual([to.slug]);
    const second = await inStep(again, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(again) }),
    );
    const last = await fresh.database
      .selectFrom('runs')
      .select('settings')
      .where('project_id', '=', to.id)
      .executeTakeFirstOrThrow();
    expect([first, second]).toEqual([ok(true), ok(true)]);
    expect(last.settings).toEqual({ ...settings, feed: `findings-${to.slug}` });
  });
});

/**
 * Lists the card families the open pause lets start.
 * @returns Each family's project id, ticket and when it was allowed, oldest first.
 */
async function allowances() {
  return fresh.database
    .selectFrom('pause_allowances')
    .innerJoin('pauses', 'pauses.id', 'pause_allowances.pause_id')
    .select([
      'pause_allowances.project_id as project',
      'pause_allowances.ticket',
      'pause_allowances.created_at as created',
    ])
    .where('pauses.resumed_at', 'is', null)
    .orderBy('pause_allowances.created_at')
    .execute();
}

describe('a move while work is paused', () => {
  test("carries the allowance of the moving card to the project it moves to, keeps when it was allowed, and leaves another card's allowance in the same project alone", async () => {
    const { mount, run, from } = await found();
    const to = await projectWith(mount);
    const other = await seedRun(fresh.database, from.id, { ticket: 'finding-2' });
    await transaction(fresh.database, (open) => pauseWork(open, null, 'Proving a card'));
    await transaction(fresh.database, (open) => allowCard(open, null, run));
    await transaction(fresh.database, (open) => allowCard(open, null, runId.parse(other)));
    const before = await allowances();
    const started = await inStep(run, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(run) }),
    );
    const listed = await allowances();
    await transaction(fresh.database, (open) => resumeWork(open, null));
    const allowedAt = (rows: typeof listed, ticket: string) =>
      rows.find((row) => row.ticket === ticket)?.created;
    expect(started).toEqual(ok(true));
    expect(listed.map(({ project, ticket }) => ({ project, ticket }))).toEqual([
      { project: to.id, ticket: 'finding-1' },
      { project: from.id, ticket: 'finding-2' },
    ]);
    expect(allowedAt(listed, 'finding-1')).toEqual(allowedAt(before, 'finding-1'));
  });

  test('a card moving to a project where the same card is allowed already keeps one allowance there', async () => {
    const { mount, run } = await found();
    const to = await projectWith(mount);
    const twin = await seedRun(fresh.database, to.id, { ticket: 'finding-1' });
    await transaction(fresh.database, (open) => pauseWork(open, null, 'Proving a card'));
    await transaction(fresh.database, (open) => allowCard(open, null, run));
    await transaction(fresh.database, (open) => allowCard(open, null, runId.parse(twin)));
    const started = await inStep(run, async (context) =>
      moveOf()(context, { project: to.slug, input: inputOf(run) }),
    );
    const listed = await allowances();
    await transaction(fresh.database, (open) => resumeWork(open, null));
    expect(started).toEqual(ok(true));
    expect(listed.map(({ project, ticket }) => ({ project, ticket }))).toEqual([
      { project: to.id, ticket: 'finding-1' },
    ]);
  });
});
