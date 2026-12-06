import { routes } from '@edgar/contracts';
import { jsonb, type JsonValue } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { deploySignal } from '@edgar/engine';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { createRunsGet, createRunsList } from '../../src/handlers/runs';
import { contextOf, seedProject, seedRun, seedStep, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const at = (minutes: number): Date =>
  new Date(Date.parse('2026-01-01T10:00:00Z') + minutes * 60_000);
const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const ada = await database
  .insertInto('members')
  .values({ identity: 'subject-ada', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();
const oldest = await seedRun(database, alpha, {
  created_at: at(0),
  ticket: 'WEB-1',
  status: 'succeeded',
  started_at: at(0),
  finished_at: at(1),
});
const asking = await seedRun(database, alpha, {
  created_at: at(1),
  status: 'waiting',
  waiting_on: 'person',
  wake_at: at(60),
  started_at: at(1),
  requested_by: ada.id,
});
const plain = await seedRun(database, alpha, { created_at: at(2) });
const ticketed = await seedRun(database, alpha, { created_at: at(2), ticket: 'WEB-1' });
const twins = [plain, ticketed].toSorted((left, right) => right.localeCompare(left));
const hidden = await seedRun(database, beta, { created_at: at(3) });

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const admin = await contextOf('admin@example.com', { default_role: 'admin' });
const titles = new Map([['linear', 'Linear']]);
const list = createRunsList({ database, titles });
const get = createRunsGet({ database, titles });

/**
 * Lists runs and returns their ids and the next cursor, checked against the route's schema.
 * @param query The raw query.
 * @param context Who asks.
 * @returns The ids and cursor.
 */
async function idsOf(query: Record<string, unknown>, context = viewer) {
  const page = await list(routes.runsList.input.parse(query), context);
  if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
  const parsed = routes.runsList.output.parse(page.value);
  return { ids: parsed.runs.map((run) => run.runId), nextCursor: parsed.nextCursor };
}

describe('runsList', () => {
  test('lists visible runs newest first, by id within one instant', async () => {
    expect(await idsOf({})).toEqual({ ids: [...twins, asking, oldest], nextCursor: null });
  });

  test('pages with the cursor without gaps or repeats', async () => {
    const first = await idsOf({ limit: 2 });
    const second = await idsOf({ limit: 2, cursor: first.nextCursor });
    expect([first.ids, second]).toEqual([twins, { ids: [asking, oldest], nextCursor: null }]);
  });

  test('shows run costs only to an Admin, in the list and on the run page', async () => {
    const costsOf = async (context: typeof viewer) => {
      const page = await list(routes.runsList.input.parse({ ids: ticketed }), context);
      const one = await get({ runId: ticketed }, context);
      return [
        page.ok ? page.value.runs.map((run) => [run.costCents, run.budgetCents]) : page.error.code,
        one.ok ? [one.value.costCents, one.value.budgetCents] : one.error.code,
      ];
    };
    expect([await costsOf(viewer), await costsOf(admin)]).toEqual([
      [[[null, null]], [null, null]],
      [[[0, 500]], [0, 500]],
    ]);
  });

  test('filters by state, ticket and project', async () => {
    expect([
      (await idsOf({ state: 'waiting' })).ids,
      (await idsOf({ ticket: 'WEB-1' })).ids,
      (await idsOf({ project: 'beta' })).ids,
      (await idsOf({ project: 'beta' }, admin)).ids,
    ]).toEqual([[asking], [ticketed, oldest], [], [hidden]]);
  });

  test('groups open runs by phase: a person wait or a pull request to merge, work in progress, and the queue', async () => {
    const gamma = await seedProject(database, 'gamma');
    const person = await seedRun(database, gamma, {
      created_at: at(10),
      status: 'waiting',
      waiting_on: 'person',
      started_at: at(10),
    });
    const merge = await seedRun(database, gamma, {
      created_at: at(11),
      status: 'waiting',
      waiting_on: 'signal',
      wake_at: at(90),
      started_at: at(11),
    });
    const review = await seedRun(database, gamma, {
      created_at: at(9),
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: 'pull.closed',
      wake_at: at(90),
      started_at: at(9),
    });
    const claimed = await seedRun(database, gamma, { created_at: at(12), status: 'claimed' });
    const running = await seedRun(database, gamma, {
      created_at: at(13),
      status: 'running',
      started_at: at(13),
    });
    const queued = await seedRun(database, gamma, { created_at: at(14), status: 'pending' });
    await seedRun(database, gamma, {
      created_at: at(15),
      status: 'succeeded',
      finished_at: at(16),
    });
    expect([
      (await idsOf({ project: 'gamma', phase: 'waiting' }, admin)).ids,
      (await idsOf({ project: 'gamma', phase: 'running' }, admin)).ids,
      (await idsOf({ project: 'gamma', phase: 'queued' }, admin)).ids,
    ]).toEqual([[person, review], [running, claimed, merge], [queued]]);
  });

  test('lists a merged run that only waits for its fix to deploy with the finished runs, not as work in progress', async () => {
    const merged = await seedProject(database, 'merged');
    const deploying = await seedRun(database, merged, {
      created_at: at(10),
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: deploySignal,
      wake_at: at(90),
      started_at: at(10),
    });
    const running = await seedRun(database, merged, {
      created_at: at(11),
      status: 'running',
      started_at: at(11),
    });
    expect([
      (await idsOf({ project: 'merged', phase: 'running' }, admin)).ids,
      (await idsOf({ project: 'merged', phase: 'finished' }, admin)).ids,
    ]).toEqual([[running], [deploying]]);
  });

  test('lists the runs that finished since a moment, each with its finish time', async () => {
    const finishing = await seedProject(database, 'finishing');
    const today = await seedRun(database, finishing, {
      created_at: at(20),
      status: 'cancelled',
      started_at: at(20),
      finished_at: at(30),
    });
    await seedRun(database, finishing, {
      created_at: at(21),
      status: 'succeeded',
      started_at: at(21),
      finished_at: at(-60),
    });
    await seedRun(database, finishing, { created_at: at(22), status: 'running' });
    const page = await list(
      routes.runsList.input.parse({
        project: 'finishing',
        phase: 'finished',
        finishedSince: at(0).toISOString(),
      }),
      admin,
    );
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    expect(
      routes.runsList.output.parse(page.value).runs.map((run) => [run.runId, run.finishedAt]),
    ).toEqual([[today, at(30).toISOString()]]);
  });

  test('lists only the runs whose card belongs to the person named', async () => {
    const owned = await seedProject(database, 'owned');
    const owner = (name: string) => ({ item: { owner: { name, role: 'assignee' } } });
    const ana = await seedRun(database, owned, { created_at: at(20), input: owner('Ana Ruiz') });
    await seedRun(database, owned, { created_at: at(21), input: owner('Alan') });
    await seedRun(database, owned, { created_at: at(22) });
    expect(await idsOf({ project: 'owned', ticketOwner: 'Ana Ruiz' }, admin)).toEqual({
      ids: [ana],
      nextCursor: null,
    });
  });

  test('lists only the runs the signed-in member started', async () => {
    const delta = await seedProject(database, 'delta');
    const member = await database
      .insertInto('members')
      .values({
        id: '0195f0a0-0000-7000-8000-000000000001',
        identity: 'subject-admin',
        email: 'admin@example.com',
        display_name: '',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const mine = await seedRun(database, delta, { created_at: at(20), requested_by: member.id });
    await seedRun(database, delta, { created_at: at(21), requested_by: ada.id });
    await seedRun(database, delta, { created_at: at(22) });
    expect(await idsOf({ project: 'delta', startedBy: 'me' }, admin)).toEqual({
      ids: [mine],
      nextCursor: null,
    });
  });

  test('filters by a member by email, a repository named in the ticket, and a start time', async () => {
    const epsilon = await seedProject(database, 'epsilon');
    const byAda = await seedRun(database, epsilon, {
      created_at: at(30),
      ticket: 'acme/web#12',
      requested_by: ada.id,
    });
    const otherRepository = await seedRun(database, epsilon, {
      created_at: at(31),
      ticket: 'acme/web-old#3',
    });
    const linear = await seedRun(database, epsilon, { created_at: at(32), ticket: 'WEB-9' });
    const query = (filters: Record<string, unknown>) =>
      idsOf({ project: 'epsilon', ...filters }, admin);
    expect([
      (await query({ startedBy: 'ada@example.com' })).ids,
      (await query({ startedBy: 'nobody@example.com' })).ids,
      (await query({ repository: 'acme/web' })).ids,
      (await query({ since: at(31).toISOString() })).ids,
    ]).toEqual([[byAda], [], [byAda], [linear, otherRepository]]);
  });

  test('searches part of the ticket, the card key or the title in any case, and matches % as itself', async () => {
    const searched = await seedProject(database, 'searched');
    const issue = await seedRun(database, searched, { created_at: at(50), ticket: 'acme/web#412' });
    const card = await seedRun(database, searched, {
      created_at: at(51),
      ticket: '00000000-0000-4000-8000-000000000999',
      input: { item: { key: 'ENG-77' } },
    });
    const titled = await seedRun(database, searched, {
      created_at: at(52),
      title: 'Cut 100% of the retries',
    });
    const query = async (search: string) =>
      (await idsOf({ project: 'searched', search }, admin)).ids;
    expect([
      await query('web#41'),
      await query('eng-7'),
      await query('RETRIES'),
      await query('100%'),
      await query('0%'),
      await query('_'),
    ]).toEqual([[issue], [card], [titled], [titled], [titled], []]);
  });

  test('names, links and finds a run of a machine-written item by the card Edgar filed for it, and its retry too', async () => {
    const alerts = await seedProject(database, 'alerts');
    const filed = { key: 'EDG-12', url: 'https://linear.example.com/acme/issue/EDG-12' };
    const item = { key: 'prod:05d61afc65ba', url: 'https://logs.example.com/day' };
    const first = await seedRun(database, alerts, {
      created_at: at(60),
      ticket: 'prod:05d61afc65ba',
      trigger_key: 'sym-prod:prod:05d61afc65ba',
      input: { item },
      settings: { filed },
    });
    const retry = await seedRun(database, alerts, {
      created_at: at(61),
      ticket: 'prod:05d61afc65ba',
      trigger_key: 'retry:run-1:1:0',
    });
    const page = await list(routes.runsList.input.parse({ project: 'alerts' }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    const named = routes.runsList.output
      .parse(page.value)
      .runs.map((run) => [run.runId, run.ticketKey, run.ticketUrl]);
    expect(named).toEqual([
      [retry, filed.key, filed.url],
      [first, filed.key, filed.url],
    ]);
    expect((await idsOf({ project: 'alerts', search: 'edg-12' }, admin)).ids).toEqual([first]);
  });

  test('never names or links a machine-written item by its own key or page before its card is filed, nor on its retry', async () => {
    const alerts = await seedProject(database, 'alerts-unfiled');
    const item = { key: 'prod:0a1b2c3d4e5f', url: 'https://logs.example.com/query?project=web' };
    const first = await seedRun(database, alerts, {
      created_at: at(62),
      ticket: 'prod:0a1b2c3d4e5f',
      trigger_key: 'sym-prod:prod:0a1b2c3d4e5f',
      input: { item },
      settings: { source: 'logs' },
    });
    const retry = await seedRun(database, alerts, {
      created_at: at(63),
      ticket: 'prod:0a1b2c3d4e5f',
      trigger_key: 'retry:run-2:1:0',
    });
    const page = await list(routes.runsList.input.parse({ project: 'alerts-unfiled' }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    const named = routes.runsList.output
      .parse(page.value)
      .runs.map((run) => [run.runId, run.ticketKey, run.ticketUrl]);
    expect(named).toEqual([
      [retry, undefined, undefined],
      [first, undefined, undefined],
    ]);
  });

  test('never lists a run a Chat message started, nor counts it, yet reads it by id', async () => {
    const chats = await seedProject(database, 'chat');
    const about = { ticket: 'acme/web#20' };
    const card = await seedRun(database, chats, { ...about, created_at: at(40) });
    const answer = { ...about, workflow: 'card.answer' };
    const comment = await seedRun(database, chats, {
      ...answer,
      created_at: at(41),
      trigger_key: 'answer:c-1',
    });
    const chat = await seedRun(database, chats, {
      ...answer,
      created_at: at(42),
      trigger_key: 'answer:ui:m-1',
    });
    const page = await list(routes.runsList.input.parse({ project: 'chat' }), admin);
    expect([page, await get({ runId: chat }, admin)]).toMatchObject([
      {
        ok: true,
        value: { runs: [{ runId: comment }, { runId: card }], total: 2, counts: { all: 2 } },
      },
      { ok: true, value: { runId: chat, ticket: about.ticket } },
    ]);
  });

  test('lists only the runs named by id, a Chat run among them', async () => {
    const named = await seedProject(database, 'named');
    const first = await seedRun(database, named, { created_at: at(45) });
    await seedRun(database, named, { created_at: at(46) });
    const chat = await seedRun(database, named, {
      created_at: at(47),
      trigger_key: 'answer:ui:m-2',
    });
    const page = await list(routes.runsList.input.parse({ ids: `${first},${chat}` }), admin);
    expect(page).toMatchObject({
      ok: true,
      value: { runs: [{ runId: chat }, { runId: first }], total: 2 },
    });
  });

  test('counts every run the query matches and what each tab matches without its state or group', async () => {
    const eta = await seedProject(database, 'eta');
    await seedRun(database, eta, { created_at: at(50), status: 'pending' });
    await seedRun(database, eta, {
      created_at: at(51),
      status: 'failed',
      failure: { code: 'error_x' },
      finished_at: at(52),
    });
    await seedRun(database, eta, {
      created_at: at(53),
      status: 'waiting',
      waiting_on: 'person',
      started_at: at(53),
    });
    await seedRun(database, eta, { created_at: at(54), status: 'running', started_at: at(54) });
    const page = await list(
      routes.runsList.input.parse({ project: 'eta', state: 'failed' }),
      admin,
    );
    expect(page).toMatchObject({
      ok: true,
      value: {
        total: 1,
        counts: { all: 4, queued: 1, running: 1, waiting: 1, failed: 1 },
      },
    });
  });

  test('skips the runs an offset names, so a page is reached by its number', async () => {
    expect(await idsOf({ limit: 2, offset: 2 })).toEqual({
      ids: [asking, oldest],
      nextCursor: null,
    });
  });

  test('sends when each run was created and started', async () => {
    const page = await list(routes.runsList.input.parse({ state: 'succeeded' }), viewer);
    expect(page).toMatchObject({
      ok: true,
      value: {
        runs: [{ runId: oldest, createdAt: at(0).toISOString(), startedAt: at(0).toISOString() }],
      },
    });
  });

  test('names every visible project, so a filter can offer them', async () => {
    const page = await list(routes.runsList.input.parse({ project: 'beta' }), viewer);
    expect(page).toMatchObject({ ok: true, value: { runs: [], projects: ['alpha'] } });
  });

  test('offers only live projects, so a project no longer in the workspace leaves the menus', async () => {
    const gone = await seedProject(database, 'gone');
    await database
      .updateTable('projects')
      .set({ archived_at: sql<Date>`now()` })
      .where('id', '=', gone)
      .execute();
    const page = await list(routes.runsList.input.parse({}), admin);
    const offered = page.ok ? page.value.projects : [];
    expect({ alpha: offered.includes('alpha'), gone: offered.includes('gone') }).toEqual({
      alpha: true,
      gone: false,
    });
  });

  test('names the requester and the question a person wait needs', async () => {
    const page = await list(routes.runsList.input.parse({ state: 'waiting' }), viewer);
    expect(page).toMatchObject({ ok: true, value: { runs: [{ who: 'Ada', needs: 'question' }] } });
  });

  test('names a run by its card through the runs of the same ticket, with its source, the title its extension declares, and its revision', async () => {
    const cards = await seedProject(database, 'cards');
    const item = { key: 'ENG-7', url: 'https://linear.example.com/acme/issue/ENG-7' };
    const runOf = (minutes: number, ticket: string, trigger: string, input: JsonValue = {}) =>
      seedRun(database, cards, {
        created_at: at(minutes),
        ticket,
        trigger_key: trigger,
        input,
      });
    const card = await runOf(10, 'card-1', 'linear:card-1', { item });
    const first = await runOf(11, 'card-1', 'revise:comment-1');
    const second = await runOf(12, 'card-1', 'revise:comment-2');
    const again = await runOf(13, 'card-1', 'retry:run-1:4:0');
    const finding = await runOf(14, 'finding-9', 'aikido:finding-9');
    const retried = await runOf(15, 'finding-9', 'retry:run-2:1:0');
    const page = await list(routes.runsList.input.parse({ project: 'cards' }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    const runs = routes.runsList.output.parse(page.value).runs;
    const named = runs.map((run) => [
      run.runId,
      run.ticketKey,
      run.ticketUrl,
      run.source,
      run.revision,
      run.origin,
      run.sourceName,
      run.originName,
    ]);
    expect(named).toEqual([
      [retried, undefined, undefined, 'retry', undefined, 'aikido', undefined, undefined],
      [finding, undefined, undefined, 'aikido', undefined, undefined, undefined, undefined],
      [again, 'ENG-7', item.url, 'retry', undefined, 'linear', undefined, 'Linear'],
      [second, 'ENG-7', item.url, 'revise', 2, undefined, undefined, undefined],
      [first, 'ENG-7', item.url, 'revise', 1, undefined, undefined, undefined],
      [card, 'ENG-7', item.url, 'linear', undefined, undefined, 'Linear', undefined],
    ]);
  });

  test('says why the watch a run waits on cannot check it, and nothing once it waits on something else', async () => {
    const watched = await seedProject(database, 'watched');
    const waitingOn = (signal: string) =>
      seedRun(database, watched, {
        status: 'waiting',
        waiting_on: 'signal',
        wait_signal: signal,
        wake_at: at(60),
        started_at: at(1),
      });
    const stuck = await waitingOn('deploy.live');
    const moved = await waitingOn('pull.closed');
    const reason = { watch: 'deploy', stage: 'placement', code: 'error_example_unauthenticated' };
    await database
      .insertInto('signals')
      .values(
        [stuck, moved].map((run) => ({
          run_id: run,
          name: 'watch.unchecked',
          dedupe_key: 'deploy:placement:error_example_unauthenticated',
          payload: jsonb(reason),
          sent_by: 'deploys',
        })),
      )
      .execute();
    const shown = await get(routes.runsGet.input.parse({ runId: stuck }), admin);
    if (!shown.ok) throw new Error(shown.error.code);
    expect(routes.runsGet.output.parse(shown.value).waitProblem).toMatchObject(reason);
    const other = await get(routes.runsGet.input.parse({ runId: moved }), admin);
    expect(other.ok && other.value.waitProblem).toBeUndefined();
    const recovered = await waitingOn('deploy.live');
    await database
      .insertInto('signals')
      .values({
        run_id: recovered,
        name: 'watch.unchecked',
        dedupe_key: 'deploy:placement:error_example_unauthenticated:cleared',
        payload: jsonb({ ...reason, cleared: true }),
        sent_by: 'deploys',
      })
      .execute();
    const checked = await get(routes.runsGet.input.parse({ runId: recovered }), admin);
    expect(checked.ok && checked.value.waitProblem).toBeUndefined();
  });

  test('refuses a cursor no page gave', async () => {
    const page = await list(routes.runsList.input.parse({ cursor: '42' }), viewer);
    expect(page).toMatchObject({ ok: false, error: { code: 'error_cursor_invalid' } });
  });

  test('passes a database failure through', async () => {
    const page = await createRunsList({ database: unreachable, titles })(
      routes.runsList.input.parse({}),
      viewer,
    );
    expect(page).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});

describe('run outcomes', () => {
  test('reads the newest pull request a run opened, the newest merge or close of it, and a newer revision of its ticket', async () => {
    const omega = await seedProject(database, 'omega');
    const ended = { status: 'succeeded', started_at: at(10), finished_at: at(12) } as const;
    const merged = await seedRun(database, omega, {
      ...ended,
      created_at: at(10),
      ticket: 'OPS-1',
    });
    const replaced = await seedRun(database, omega, {
      ...ended,
      created_at: at(11),
      ticket: 'OPS-2',
    });
    const revision = await seedRun(database, omega, {
      created_at: at(13),
      ticket: 'OPS-2',
      trigger_key: 'revise:ops-2',
    });
    for (const seq of [1, 2])
      await seedStep(database, merged, {
        name: 'draft',
        seq,
        iteration: seq,
        stage: 0,
        status: 'succeeded',
        started_at: at(10),
        finished_at: at(11),
        output: { pull: { url: `https://github.com/acme/web/pull/${seq}` } },
      });
    const signal = (state: string, minute: number) => ({
      run_id: merged,
      name: 'pull.closed',
      dedupe_key: `2:${state}`,
      payload: jsonb({ number: 2, state }),
      sent_by: 'pulls',
      created_at: at(minute),
    });
    await database
      .insertInto('signals')
      .values([signal('closed', 14), signal('merged', 15), signal('conflicting', 16)])
      .execute();
    const page = await list(routes.runsList.input.parse({ project: 'omega', limit: 10 }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    expect(
      routes.runsList.output
        .parse(page.value)
        .runs.map((run) => [run.runId, run.outcome, run.pullUrl]),
    ).toEqual([
      [revision, undefined, undefined],
      [replaced, 'replaced', undefined],
      [merged, 'merged', 'https://github.com/acme/web/pull/2'],
    ]);
  });

  test('shows a run whose card asked only for a review as done with the pull request it handed on, and not the forge word of a run that ended on a merge', async () => {
    const kappa = await seedProject(database, 'kappa');
    const ran = async (minute: number, ticket: string, output: JsonValue) => {
      const run = await seedRun(database, kappa, {
        status: 'succeeded',
        created_at: at(minute),
        started_at: at(minute),
        finished_at: at(minute),
        ticket,
      });
      await seedStep(database, run, { name: 'ended', seq: 3, stage: 8, output });
      return run;
    };
    const handed = await ran(40, 'OPS-11', {
      handed: { link: 'https://github.com/acme/web/pull/9' },
    });
    const closed = await ran(39, 'OPS-12', {
      number: 4,
      state: 'merged',
      url: 'https://github.com/acme/web/pull/4',
    });
    const page = await list(routes.runsList.input.parse({ project: 'kappa', limit: 10 }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    expect(
      routes.runsList.output
        .parse(page.value)
        .runs.map((run) => [run.runId, run.state, run.outcome, run.pullUrl]),
    ).toEqual([
      [handed, 'succeeded', undefined, 'https://github.com/acme/web/pull/9'],
      [closed, 'succeeded', undefined, undefined],
    ]);
  });

  test('names the branch a run works on from its latest step that stored one, and none before it made one', async () => {
    const tau = await seedProject(database, 'tau');
    const branched = await seedRun(database, tau, { created_at: at(30), ticket: 'OPS-9' });
    const fresh = await seedRun(database, tau, { created_at: at(31), ticket: 'OPS-10' });
    const outputs = [{ plan: 'x' }, { branch: 'edgar/first' }, { branch: 'edgar/second' }, null];
    for (const [seq, output] of outputs.entries())
      await seedStep(database, branched, {
        name: `step-${seq}`,
        seq,
        stage: 0,
        status: 'succeeded',
        started_at: at(30),
        finished_at: at(30),
        ...(output === null ? {} : { output }),
      });
    await seedStep(database, fresh, { name: 'plan', seq: 0, stage: 0, output: { plan: 'y' } });
    const page = await list(routes.runsList.input.parse({ project: 'tau', limit: 10 }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    expect(
      routes.runsList.output.parse(page.value).runs.map((run) => [run.runId, run.branch]),
    ).toEqual([
      [fresh, undefined],
      [branched, 'edgar/second'],
    ]);
    const shown = await get({ runId: branched }, admin);
    if (!shown.ok) throw new Error(`the run failed: ${shown.error.code}`);
    expect(routes.runsGet.output.parse(shown.value).branch).toBe('edgar/second');
  });

  test('shows a retry, and a retry of it, the pull request of the run they retry, until a retry drafts its own', async () => {
    const sigma = await seedProject(database, 'sigma');
    const draft = async (run: string, pull: number) =>
      seedStep(database, run, {
        name: 'draft',
        seq: 1,
        iteration: 1,
        stage: 0,
        status: 'succeeded',
        started_at: at(20),
        finished_at: at(21),
        output: { pull: { url: `https://github.com/acme/web/pull/${pull}` } },
      });
    const first = await seedRun(database, sigma, { created_at: at(20), ticket: 'OPS-7' });
    await draft(first, 7);
    const retry = await seedRun(database, sigma, {
      created_at: at(22),
      ticket: 'OPS-7',
      trigger_key: 'retry:ops-7:1',
      retry_of: first,
      retry_from_stage: 3,
    });
    const again = await seedRun(database, sigma, {
      created_at: at(23),
      ticket: 'OPS-7',
      trigger_key: 'retry:ops-7:2',
      retry_of: retry,
      retry_from_stage: 3,
    });
    const redrafted = await seedRun(database, sigma, {
      created_at: at(24),
      ticket: 'OPS-7',
      trigger_key: 'retry:ops-7:3',
      retry_of: again,
      retry_from_stage: 0,
    });
    await draft(redrafted, 8);
    const page = await list(routes.runsList.input.parse({ project: 'sigma', limit: 10 }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    const shown = await get({ runId: again }, admin);
    if (!shown.ok) throw new Error(`the run failed: ${shown.error.code}`);
    expect(
      routes.runsList.output.parse(page.value).runs.map((run) => [run.runId, run.pullUrl]),
    ).toEqual([
      [redrafted, 'https://github.com/acme/web/pull/8'],
      [again, 'https://github.com/acme/web/pull/7'],
      [retry, 'https://github.com/acme/web/pull/7'],
      [first, 'https://github.com/acme/web/pull/7'],
    ]);
    expect(routes.runsGet.output.parse(shown.value).pullUrl).toBe(
      'https://github.com/acme/web/pull/7',
    );
  });
});

describe('a run that pushes to a pull request it did not open', () => {
  test('shows the pull request a revision works on, from its first step on, in the list and on its page', async () => {
    const upsilon = await seedProject(database, 'upsilon');
    const opener = await seedRun(database, upsilon, { created_at: at(40), ticket: 'OPS-11' });
    const url = 'https://github.com/acme/web/pull/11';
    await seedStep(database, opener, {
      name: 'draft',
      seq: 1,
      stage: 6,
      status: 'succeeded',
      started_at: at(40),
      finished_at: at(40),
      output: { pull: { number: 11, url } },
    });
    const revision = await seedRun(database, upsilon, {
      created_at: at(41),
      ticket: 'OPS-11',
      trigger_key: 'revise:ops-11:c-1',
    });
    await seedStep(database, revision, {
      name: 'taken',
      seq: 0,
      stage: 0,
      status: 'succeeded',
      started_at: at(41),
      finished_at: at(41),
      output: { branch: 'edgar/ops-11', pull: { number: 11, url } },
    });
    const page = await list(routes.runsList.input.parse({ project: 'upsilon', limit: 10 }), admin);
    if (!page.ok) throw new Error(`the list failed: ${page.error.code}`);
    expect(
      routes.runsList.output.parse(page.value).runs.map((run) => [run.runId, run.pullUrl]),
    ).toEqual([
      [revision, url],
      [opener, url],
    ]);
    const shown = await get({ runId: revision }, admin);
    if (!shown.ok) throw new Error(`the run failed: ${shown.error.code}`);
    expect(routes.runsGet.output.parse(shown.value).pullUrl).toBe(url);
  });
});

describe('runsGet', () => {
  test('reads a visible run with its header facts', async () => {
    const found = await get({ runId: asking }, viewer);
    if (!found.ok) throw new Error(`the read failed: ${found.error.code}`);
    expect(routes.runsGet.output.parse(found.value)).toMatchObject({
      runId: asking,
      state: 'waiting',
      project: 'alpha',
      who: 'Ada',
      question: null,
      approval: null,
    });
  });

  test('shows the newest question asked for the step the run waits at, keyed by that step', async () => {
    const zeta = await seedProject(database, 'zeta');
    const parked = await seedRun(database, zeta, {
      status: 'waiting',
      waiting_on: 'person',
      started_at: at(5),
    });
    const park = await seedStep(database, parked, {
      name: 'park',
      seq: 0,
      stage: 0,
      kind: 'wait',
      status: 'waiting',
      started_at: at(6),
    });
    const options = [
      { optionId: 'one_more_round', label: 'One more round' },
      { optionId: 'stop', label: 'Stop' },
    ];
    await database
      .insertInto('questions')
      .values([
        {
          run_id: parked,
          wait_step: 'park',
          prompt: 'Older?',
          options: JSON.stringify([]),
          asked_at: at(1),
        },
        {
          run_id: parked,
          wait_step: 'blocked',
          prompt: 'Other wait?',
          options: JSON.stringify([]),
          asked_at: at(4),
        },
        {
          run_id: parked,
          wait_step: 'park',
          prompt: 'Keep going?',
          options: JSON.stringify(options),
          asked_at: at(3),
        },
      ])
      .execute();
    const found = await get({ runId: parked }, admin);
    if (!found.ok) throw new Error(`the read failed: ${found.error.code}`);
    expect(routes.runsGet.output.parse(found.value).question).toEqual({
      questionId: park,
      prompt: 'Keep going?',
      options,
      recommendation: null,
    });
  });

  test('lists each question the run asked, oldest first, with the answer a step got', async () => {
    const project = await seedProject(database, 'questioned');
    const rounds = await seedRun(database, project, {
      status: 'waiting',
      waiting_on: 'person',
      started_at: at(5),
    });
    const first = await seedStep(database, rounds, {
      name: 'ci-park',
      seq: 0,
      stage: 0,
      kind: 'wait',
      status: 'succeeded',
      started_at: at(6),
      finished_at: at(7),
    });
    const second = await seedStep(database, rounds, {
      name: 'ci-park-2',
      seq: 1,
      stage: 0,
      kind: 'wait',
      status: 'waiting',
      started_at: at(8),
    });
    await database
      .insertInto('questions')
      .values([
        {
          run_id: rounds,
          wait_step: 'ci-park',
          prompt: 'CI failed. Try one more round?',
          options: JSON.stringify([{ optionId: 'one_more_round', label: 'One more round' }]),
          asked_at: at(6),
        },
        {
          run_id: rounds,
          wait_step: 'ci-park-2',
          prompt: 'CI failed again. Try round 2?',
          options: JSON.stringify([]),
          asked_at: at(8),
        },
      ])
      .execute();
    await database
      .insertInto('signals')
      .values({
        run_id: rounds,
        name: 'question.answered',
        dedupe_key: `question:${first}`,
        payload: jsonb({ answer: 'one_more_round', text: 'the flake is known' }),
        sent_by: 'web',
      })
      .execute();
    const found = await get({ runId: rounds }, admin);
    if (!found.ok) throw new Error(`the read failed: ${found.error.code}`);
    const asked = routes.runsGet.output.parse(found.value).asked;
    expect(
      asked?.map((question) => [question.stepId, question.prompt, question.answer?.text]),
    ).toEqual([
      [first, 'CI failed. Try one more round?', 'One more round: the flake is known'],
      [second, 'CI failed again. Try round 2?', undefined],
    ]);
  });

  test('answers not found for a run in a project the member cannot see, or no run', async () => {
    expect([
      await get({ runId: hidden }, viewer),
      await get({ runId: crypto.randomUUID() }, viewer),
      (await get({ runId: hidden }, admin)).ok,
    ]).toMatchObject([
      { ok: false, error: { code: 'error_run_not_found', kind: 'not_found' } },
      { ok: false, error: { code: 'error_run_not_found' } },
      true,
    ]);
  });

  test('passes a database failure through', async () => {
    const found = await createRunsGet({ database: unreachable, titles })({ runId: asking }, viewer);
    expect(found).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});
