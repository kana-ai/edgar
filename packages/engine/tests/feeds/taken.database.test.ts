import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  err,
  feedPosition,
  microUsd,
  ok,
  runId,
  untrusted,
  upstreamId,
  type Assignee,
  type Feeder,
  type ProjectId,
  type ProviderError,
  type Result,
  type UpstreamId,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import type { OwedTarget, OwedWrite } from '../../src/delivery/owed';
import { pollFeed } from '../../src/feeds/poll';
import { heldCards, watchedCards } from '../../src/feeds/taken';
import type { PollOptions } from '../../src/feeds/types';
import { syncFeeds } from '../../src/feeds/sync';
import { placeRun, release, seedProject, sendBack, testWorkflow } from '../seed';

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

const rateLimited: ProviderError = {
  code: 'error_tracker_rate_limited',
  kind: 'rate_limited',
  message: 'The tracker asked to slow down.',
  fix: 'Wait for the limit to reset.',
  retry: 'temporary',
  progress: 'refused',
  provider: 'tracker',
  operation: 'assignees',
  vendorCode: 'RATELIMITED',
  target: undefined,
  cause: undefined,
};

/**
 * A feeder whose first poll brings the given cards and whose assignees reader gives the next answer, repeating the last.
 * @param ids The cards the first poll brings.
 * @param answers The assignees answers in order.
 * @returns The feeder and the ids each assignees call asked about.
 */
function feeder(
  ids: readonly string[],
  answers: readonly Result<ReadonlyMap<UpstreamId, Assignee>, ProviderError>[],
): { readonly feeder: Feeder; readonly asked: (readonly string[])[] } {
  const asked: (readonly string[])[] = [];
  const items = ids.map((id) => ({
    upstreamId: upstreamId.parse(id),
    version: '2099-01-01T00:00:00.000Z',
    author: { id: 'author-team', email: 'team@example.com' },
    title: untrusted(`Card ${id}`),
    body: untrusted('Please fix it.'),
    labels: [],
    url: `https://tracker.example.com/${id}`,
    state: 'open' as const,
  }));
  return {
    asked,
    feeder: {
      poll: async (position) =>
        ok({
          items: position === null ? items : [],
          next: feedPosition.parse('p'),
          complete: true,
        }),
      assignees: async (cards) => {
        asked.push([...cards]);
        const answer = answers[Math.min(asked.length - 1, answers.length - 1)];
        if (answer === undefined) throw new Error('the fake feeder has no answer');
        return answer;
      },
    },
  };
}

/**
 * An owed move that hands a card to a person while its run waits on them.
 * @param assignee The person, as an assignee write names them.
 * @returns The status write's desired value.
 */
function handOver(assignee: string): string {
  return JSON.stringify({ state: 'Waiting', ahead: [], behind: [], stage: 'waiting', assignee });
}

/**
 * The options of one tick over one fake feeder.
 * @param source The feeder.
 * @returns The options.
 */
function options(source: Feeder): PollOptions {
  return {
    feeders: new Map([['cards', { feeder: source, kind: 'cards' }]]),
    workflows: [testWorkflow()],
    access: { grants: [{ email: 'team@example.com', role: 'operator' }], bots: [] },
    release,
    budget: microUsd.parse(1_000_000),
    deadlineSeconds: 3600,
    timeoutSeconds: 5,
    maxPages: 5,
    signal: new AbortController().signal,
    kinds: new Map(),
  };
}

/**
 * Creates one project with one feed, archiving the feeds of earlier tests, and polls it once, without asking who has a card, so each card starts a run, then puts every run on a question asked in a thread.
 * @param source The feeder.
 * @returns The project.
 */
async function waitingOnPeople(source: Feeder): Promise<ProjectId> {
  const project = await seedProject(database());
  const feeders = [
    { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker: 'none' },
  ];
  await transaction(database(), async (open) =>
    ok(await syncFeeds(open, [{ projectId: project, feeders }])),
  );
  await pollFeed(database(), options({ poll: source.poll }));
  const runs = await runsOf(project);
  for (const run of runs) {
    await placeRun(database(), runId.parse(run.id), 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'answer' })
      .where('id', '=', run.id)
      .execute();
    await database()
      .insertInto('outbox')
      .values({
        subscriber: 'notifier',
        run_id: run.id,
        dedupe_key: `${run.id}:question`,
        payload: jsonb({ kind: 'question', card: { title: 'A card' }, question: 'Ship it?' }),
        max_attempts: 5,
        status: 'delivered',
        delivered_at: new Date(),
        thread: 'C0123456789:1700000000.000100',
      })
      .execute();
  }
  await due(project);
  return project;
}

/**
 * Makes the project's feed due now.
 * @param project The project.
 * @returns Once it is due.
 */
async function due(project: ProjectId): Promise<void> {
  await sql`UPDATE cursors SET due_at = now() - interval '1 second' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${project} AND feeds.archived_at IS NULL`.execute(
    database(),
  );
}

/**
 * Reads a project's runs by card.
 * @param project The project.
 * @returns Each run's id, card and status.
 */
async function runsOf(project: ProjectId) {
  return database()
    .selectFrom('runs')
    .select(['id', 'ticket', 'status'])
    .where('project_id', '=', project)
    .orderBy('ticket')
    .execute();
}

/**
 * Reads the thread updates queued for a project's runs: taken, and how each run ended.
 * @param project The project.
 * @returns Each update's dedupe key and payload.
 */
async function takenOf(project: ProjectId) {
  return database()
    .selectFrom('outbox')
    .innerJoin('runs', 'runs.id', 'outbox.run_id')
    .select(['outbox.dedupe_key', 'outbox.payload'])
    .where('runs.project_id', '=', project)
    .where((row) =>
      row.or([
        row('outbox.dedupe_key', 'like', '%:taken'),
        row('outbox.dedupe_key', 'like', '%:ended'),
      ]),
    )
    .execute();
}

/**
 * Starts a waiting retry of a run, as the retry route makes one, and ends the run it retries.
 * @param run The run retried.
 * @returns The retry's id.
 */
async function retryOf(run: string): Promise<string> {
  const copied = await sql<{ readonly id: string }>`
    INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, ticket, budget_micro_usd, deadline_at, deadline_seconds, settings, input, retry_of, retry_from_stage)
    SELECT project_id, workflow, workflow_fingerprint, release, 'retry:' || id, title, ticket, budget_micro_usd, deadline_at, deadline_seconds, settings, input, id, 0
    FROM runs WHERE id = ${run}
    RETURNING id::text AS id`.execute(database());
  const retry = runId.parse(copied.rows[0]?.id ?? '');
  await database()
    .updateTable('runs')
    .set({ status: 'cancelled', waiting_on: null, wait_signal: null, finished_at: new Date() })
    .where('id', '=', run)
    .execute();
  await placeRun(database(), retry, 'waiting');
  return retry;
}

const lead: Assignee = {
  kind: 'person',
  person: { name: 'Lead', email: 'lead@example.com' },
};

describe('pollFeed on cards a person took', () => {
  test('tells the thread a person took the card and cancels its run, in one update and not a second that it was cancelled, and leaves the cards still with EDGAR alone', async () => {
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('c-1'), lead],
      [upstreamId.parse('c-2'), { kind: 'edgar' }],
      [upstreamId.parse('c-3'), { kind: 'edgar' }],
    ]);
    const source = feeder(['c-1', 'c-2', 'c-3'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const tally = await pollFeed(database(), options(source.feeder));
    await due(project);
    await pollFeed(database(), options(source.feeder));
    const runs = await runsOf(project);
    const taken = runs[0]?.id ?? '';
    const journal = await database()
      .selectFrom('step_events')
      .select(['actor_kind', 'actor_id', 'data'])
      .where('run_id', '=', taken)
      .where('type', '=', 'run_cancelled')
      .execute();
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 0, started: 0, outcome: 'caught_up' }),
    );
    expect(runs.map((run) => [run.ticket, run.status])).toEqual([
      ['c-1', 'cancelled'],
      ['c-2', 'waiting'],
      ['c-3', 'waiting'],
    ]);
    expect(journal).toEqual([
      {
        actor_kind: 'feeder',
        actor_id: 'cards',
        data: { by: 'cards', reason: 'A person took the card.' },
      },
    ]);
    expect(await takenOf(project)).toEqual([
      {
        dedupe_key: `${taken}:ended`,
        payload: {
          kind: 'question_update',
          question: `${taken}:question`,
          update: { kind: 'taken', by: { name: 'Lead', email: 'lead@example.com' } },
        },
      },
    ]);
    expect(source.asked.map((ids) => [...ids].sort())).toEqual([
      ['c-1', 'c-2', 'c-3'],
      ['c-2', 'c-3'],
    ]);
  });

  test('leaves the run waiting on a card Edgar handed to the member it waits on, and cancels it once another person takes the card', async () => {
    const lead2 = { name: 'Lead', email: 'Lead@Example.com' };
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('h-1'), { kind: 'person', person: lead2 }],
      [upstreamId.parse('h-2'), { kind: 'person', person: lead2 }],
    ]);
    const source = feeder(['h-1', 'h-2'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const [first, second] = await runsOf(project);
    for (const [run, desired] of [
      [first, 'person:lead@example.com'],
      [second, 'person:ana@example.com'],
    ] as const)
      await database()
        .insertInto('owed_writes')
        .values({
          extension: 'cards',
          target: run?.ticket ?? '',
          slot: 'status',
          desired: jsonb(handOver(desired)),
          run_id: run?.id ?? null,
        })
        .execute();
    await pollFeed(database(), options(source.feeder));
    expect((await runsOf(project)).map((run) => [run.ticket, run.status])).toEqual([
      ['h-1', 'waiting'],
      ['h-2', 'cancelled'],
    ]);
  });

  test('cancels a pending run and asks a running run to stop once a person takes their card', async () => {
    const source = feeder(
      ['p-1', 'p-2'],
      [
        ok(
          new Map<UpstreamId, Assignee>([
            [upstreamId.parse('p-1'), lead],
            [upstreamId.parse('p-2'), lead],
          ]),
        ),
      ],
    );
    const project = await waitingOnPeople(source.feeder);
    const [pending, running] = await runsOf(project);
    await placeRun(database(), runId.parse(pending?.id ?? ''), 'pending');
    await placeRun(database(), runId.parse(running?.id ?? ''), 'running');
    await pollFeed(database(), options(source.feeder));
    const rows = await database()
      .selectFrom('runs')
      .select(['ticket', 'status', sql<boolean>`cancel_requested_at IS NOT NULL`.as('asked')])
      .where('project_id', '=', project)
      .orderBy('ticket')
      .execute();
    expect(rows).toEqual([
      { ticket: 'p-1', status: 'cancelled', asked: false },
      { ticket: 'p-2', status: 'running', asked: true },
    ]);
  });

  test('ends the run of a card nobody holds, leaves one the tracker does not find, and leaves one a run of its retry chain handed to nobody', async () => {
    const nobody: Assignee = { kind: 'nobody' };
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('n-1'), nobody],
      [upstreamId.parse('n-3'), nobody],
    ]);
    const source = feeder(['n-1', 'n-2', 'n-3'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const handing = (await runsOf(project))[2];
    await database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: 'n-3',
        slot: 'status',
        desired: jsonb(handOver('none')),
        run_id: handing?.id ?? null,
      })
      .execute();
    await pollFeed(database(), options(source.feeder));
    const reasons = await database()
      .selectFrom('step_events')
      .innerJoin('runs', 'runs.id', 'step_events.run_id')
      .select(['runs.ticket', sql<string>`step_events.data->>'reason'`.as('reason')])
      .where('runs.project_id', '=', project)
      .where('step_events.type', '=', 'run_cancelled')
      .orderBy('runs.ticket')
      .execute();
    expect((await runsOf(project)).map((run) => [run.ticket, run.status])).toEqual([
      ['n-1', 'cancelled'],
      ['n-2', 'waiting'],
      ['n-3', 'waiting'],
    ]);
    expect(reasons).toEqual([
      { ticket: 'n-1', reason: 'The card is no longer assigned to EDGAR.' },
    ]);
    expect(
      (await takenOf(project)).filter((row) => JSON.stringify(row.payload).includes('"taken"')),
    ).toEqual([]);
  });

  test('leaves the retry of a run that handed its card to the member who holds it now, since that hand-over is its own chain', async () => {
    const source = feeder(['r-1'], [ok(new Map([[upstreamId.parse('r-1'), lead]]))]);
    const project = await waitingOnPeople(source.feeder);
    const first = runId.parse((await runsOf(project))[0]?.id ?? '');
    await database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: 'r-1',
        slot: 'status',
        desired: jsonb(handOver('person:lead@example.com')),
        run_id: first,
      })
      .execute();
    const retry = await retryOf(first);
    await pollFeed(database(), options(source.feeder));
    expect(await statusOf(retry)).toBe('waiting');
  });

  test('cancels the run once a person takes a card an earlier run handed to them, since this run handed it to nobody', async () => {
    const lead3 = { name: 'Lead', email: 'lead@example.com' };
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('h-3'), { kind: 'person', person: lead3 }],
      [upstreamId.parse('h-4'), { kind: 'edgar' }],
    ]);
    const source = feeder(['h-3', 'h-4'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const [waiting, earlier] = await runsOf(project);
    await database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: waiting?.ticket ?? '',
        slot: 'status',
        desired: jsonb(handOver('person:lead@example.com')),
        run_id: earlier?.id ?? null,
      })
      .execute();
    await pollFeed(database(), options(source.feeder));
    expect((await runsOf(project)).map((run) => [run.ticket, run.status])).toEqual([
      ['h-3', 'cancelled'],
      ['h-4', 'waiting'],
    ]);
  });

  test("gives the feeder the cards of the mount's unended runs on each poll, so a card handed to a person is still read, and never an ended run's card", async () => {
    const source = feeder(['v-1', 'v-2'], [ok(new Map())]);
    const watched: (readonly string[])[] = [];
    const recording: Feeder = {
      ...source.feeder,
      poll: async (position, signal, cards = []) => {
        watched.push([...cards]);
        return source.feeder.poll(position, signal, cards);
      },
    };
    const project = await waitingOnPeople(recording);
    const [ended] = await runsOf(project);
    await database()
      .updateTable('runs')
      .set({ status: 'cancelled', waiting_on: null, finished_at: new Date() })
      .where('id', '=', ended?.id ?? '')
      .execute();
    await pollFeed(database(), options(recording));
    expect(watched.map((cards) => [...cards].sort())).toEqual([[], ['v-2']]);
  });

  test('gives the feeder the cards of the newest runs first when more runs are unended than one poll reads by id, the same set however the runs change meanwhile', async () => {
    const project = await waitingOnPeople(feeder(['n-1'], [ok(new Map())]).feeder);
    const [first] = await runsOf(project);
    const copy = (key: string, ticket: string, at: string) => sql`
      INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, ticket, status, waiting_on, wait_signal, budget_micro_usd, deadline_at, deadline_seconds, settings, input, started_at, created_at)
      SELECT project_id, workflow, workflow_fingerprint, release, ${key} || n, title, ${ticket} || n, status, waiting_on, wait_signal, budget_micro_usd, deadline_at, deadline_seconds, settings, input, started_at, now() - ${at}::interval - n * interval '1 second'
      FROM runs, generate_series(1, 200) AS n WHERE runs.id = ${first?.id ?? ''}`;
    await copy('cards:o-', 'o-', '2 days').execute(database());
    await database()
      .updateTable('runs')
      .set({ created_at: sql<Date>`now() - interval '3 days'` })
      .where('id', '=', first?.id ?? '')
      .execute();
    await copy('cards:x-', 'x-', '1 hour').execute(database());
    const before = await watchedCards(database(), 'cards');
    await database()
      .updateTable('runs')
      .set({ updated_at: sql<Date>`now() + interval '1 minute'` })
      .where('project_id', '=', project)
      .where('ticket', 'like', 'o-%')
      .execute();
    const after = await watchedCards(database(), 'cards');
    if (!before.ok || !after.ok) throw new Error('the watched cards could not be read');
    expect(before.value.map(String).every((card) => card.startsWith('x-'))).toBe(true);
    expect([...after.value].sort()).toEqual([...before.value].sort());
  });

  test('tells the thread once that a person took the card of a run that was sent back', async () => {
    const source = feeder(
      ['c-1'],
      [ok(new Map<UpstreamId, Assignee>([[upstreamId.parse('c-1'), lead]]))],
    );
    const project = await waitingOnPeople(source.feeder);
    const run = runId.parse((await runsOf(project))[0]?.id ?? '');
    await sendBack(database(), run);
    await pollFeed(database(), options(source.feeder));
    const updates = await database()
      .selectFrom('outbox')
      .select(sql<string>`payload->'update'->>'kind'`.as('kind'))
      .where('run_id', '=', run)
      .where('dedupe_key', 'like', `${run}:ended%`)
      .execute();
    expect(updates.map((row) => row.kind)).toEqual(['taken']);
  });

  test('asks about the waiting next run of a card once its first run ended', async () => {
    const source = feeder(['c-1', 'c-2'], [ok(new Map<UpstreamId, Assignee>())]);
    const project = await waitingOnPeople(source.feeder);
    const [first, second] = await runsOf(project);
    await placeRun(database(), runId.parse(first?.id ?? ''), 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'succeeded', waiting_on: null, wait_signal: null, finished_at: new Date() })
      .where('id', '=', first?.id ?? '')
      .execute();
    await database()
      .updateTable('runs')
      .set({ ticket: 'c-1', trigger_key: 'cards:c-1:recurrence:1' })
      .where('id', '=', second?.id ?? '')
      .execute();
    await pollFeed(database(), options(source.feeder));
    expect(source.asked).toEqual([['c-1']]);
  });

  test("asks about a retry of the feed's own cards only, never a retry of another source's ticket", async () => {
    const source = feeder(['c-1', 'c-2', 'c-3'], [ok(new Map<UpstreamId, Assignee>())]);
    const project = await waitingOnPeople(source.feeder);
    const [first, second, third] = await runsOf(project);
    await database()
      .updateTable('runs')
      .set({
        ticket: 'c-1',
        trigger_key: 'retry:c-1',
        retry_of: first?.id ?? null,
        retry_from_stage: 0,
      })
      .where('id', '=', second?.id ?? '')
      .execute();
    await database()
      .updateTable('runs')
      .set({
        ticket: 'alert-9',
        trigger_key: 'alerts:alert-9',
        retry_of: first?.id ?? null,
        retry_from_stage: 0,
      })
      .where('id', '=', third?.id ?? '')
      .execute();
    await pollFeed(database(), options(source.feeder));
    expect(source.asked.map((ids) => [...ids].sort())).toEqual([['c-1']]);
  });

  test('leaves the run waiting and names the failure in the tally when the tracker cannot tell who has the card', async () => {
    const source = feeder(['c-1'], [err(rateLimited)]);
    const project = await waitingOnPeople(source.feeder);
    const tally = await pollFeed(database(), options(source.feeder));
    expect(tally).toEqual(
      ok({
        feed: 'cards',
        pages: 1,
        stored: 0,
        started: 0,
        outcome: 'caught_up',
        takenCheck: 'error_tracker_rate_limited',
      }),
    );
    expect((await runsOf(project)).map((run) => run.status)).toEqual(['waiting']);
    expect(await takenOf(project)).toEqual([]);
  });
});

/**
 * Moves a project's run of a card to a new project that reads no feed of the mount, as a move there leaves it: under the same feed, which `feed_project` names with its project.
 * @param project The project that owns the feed.
 * @param card The card.
 * @returns The run's id.
 */
async function movedOut(project: ProjectId, card: string): Promise<string> {
  const away = await seedProject(database());
  const run = await database()
    .updateTable('runs')
    .set((row) => ({
      project_id: away,
      settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: project })}`,
    }))
    .where('project_id', '=', project)
    .where('ticket', '=', card)
    .returning('id')
    .executeTakeFirstOrThrow();
  return run.id;
}

/**
 * Reads a run's status.
 * @param run The run.
 * @returns Its status.
 */
async function statusOf(run: string): Promise<string> {
  const row = await database()
    .selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  return row.status;
}

/**
 * Starts a part of a change in a project of its own with no feed of the mount, as the run that planned the change starts it, ends that planning run, and puts the part on its merge wait.
 * @param planner The run that planned the change.
 * @returns The part's id.
 */
async function partOf(planner: string): Promise<string> {
  const home = await seedProject(database());
  const copied = await sql<{ readonly id: string }>`
    INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, ticket, budget_micro_usd, deadline_at, deadline_seconds, settings, input)
    SELECT ${home}, workflow, workflow_fingerprint, release, 'part:' || id || ':other', title, ticket, budget_micro_usd, deadline_at, deadline_seconds, '{}'::jsonb, jsonb_build_object('part', jsonb_build_object('of', id::text))
    FROM runs WHERE id = ${planner}
    RETURNING id::text AS id`.execute(database());
  const part = runId.parse(copied.rows[0]?.id ?? '');
  await database()
    .updateTable('runs')
    .set({ status: 'cancelled', waiting_on: null, wait_signal: null, finished_at: new Date() })
    .where('id', '=', planner)
    .execute();
  await placeRun(database(), part, 'waiting');
  return part;
}

describe('pollFeed on the part runs of a change across repositories', () => {
  test('cancels a waiting part once a person takes the card, though its planning run ended and its project reads no feed of the mount', async () => {
    const source = feeder(['p-1'], [ok(new Map([[upstreamId.parse('p-1'), lead]]))]);
    const project = await waitingOnPeople(source.feeder);
    const part = await partOf((await runsOf(project))[0]?.id ?? '');
    await pollFeed(database(), options(source.feeder));
    expect(await statusOf(part)).toBe('cancelled');
    expect(source.asked).toEqual([['p-1']]);
  });

  test('leaves the part waiting while the card is with Edgar, or with the person its planning run handed it to', async () => {
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('p-2'), { kind: 'edgar' }],
      [upstreamId.parse('p-3'), lead],
    ]);
    const source = feeder(['p-2', 'p-3'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const [kept, handed] = await runsOf(project);
    await database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: 'p-3',
        slot: 'status',
        desired: jsonb(handOver('person:lead@example.com')),
        run_id: handed?.id ?? null,
      })
      .execute();
    const parts = [await partOf(kept?.id ?? ''), await partOf(handed?.id ?? '')];
    await pollFeed(database(), options(source.feeder));
    expect(await Promise.all(parts.map(statusOf))).toEqual(['waiting', 'waiting']);
  });

  test('keeps reading the card of a live part by id once its planning run ended', async () => {
    const source = feeder(['p-4'], [ok(new Map())]);
    const project = await waitingOnPeople(source.feeder);
    await partOf((await runsOf(project))[0]?.id ?? '');
    expect(await watchedCards(database(), 'cards')).toEqual(ok([upstreamId.parse('p-4')]));
  });
});

describe('pollFeed on a card moved to a project that reads no feed of its mount', () => {
  test('cancels the moved run once a person takes the card', async () => {
    const source = feeder(['m-1'], [ok(new Map([[upstreamId.parse('m-1'), lead]]))]);
    const project = await waitingOnPeople(source.feeder);
    const moved = await movedOut(project, 'm-1');
    await pollFeed(database(), options(source.feeder));
    expect(await statusOf(moved)).toBe('cancelled');
  });

  test('keeps reading the moved card by id once it leaves the filter, so its close is seen', async () => {
    const source = feeder(['m-2'], [ok(new Map())]);
    const closing: Feeder = {
      ...source.feeder,
      poll: async (position, signal, cards = []) => {
        if (position === null) return source.feeder.poll(position, signal, cards);
        const closed = cards.map((id) => ({
          upstreamId: upstreamId.parse(id),
          version: '2099-01-02T00:00:00.000Z',
          author: { id: 'author-team', email: 'team@example.com' },
          title: untrusted(`Card ${id}`),
          body: untrusted('Please fix it.'),
          labels: [],
          url: `https://tracker.example.com/${id}`,
          state: 'closed' as const,
        }));
        return ok({ items: closed, next: feedPosition.parse('q'), complete: true });
      },
    };
    const project = await waitingOnPeople(closing);
    const moved = await movedOut(project, 'm-2');
    await pollFeed(database(), options(closing));
    expect(await statusOf(moved)).toBe('cancelled');
  });
});

/**
 * An owed write of a run to a card of the cards mount.
 * @param run The run that owes it.
 * @param target The card.
 * @param slot The slot.
 * @returns The claimed write.
 */
function owedOf(run: string, target: string, slot = 'comment:question'): OwedWrite {
  return {
    id: '0195f0a0-0000-7000-8000-0000000000aa',
    extension: 'cards',
    target,
    slot,
    desired: 'I need your answer.',
    version: 1,
    runId: runId.parse(run),
    attempts: 1,
    possiblySent: false,
    lease: { epoch: 1, tokenHash: Buffer.from('lease') },
  };
}

/**
 * An owed-write target that records the cards each write was sent to.
 * @returns The target and the cards written.
 */
function recording(): { readonly target: OwedTarget; readonly sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    target: {
      find: async () => ok('absent'),
      write: async (write) => {
        sent.push(write.target);
        return ok(undefined);
      },
    },
  };
}

/**
 * Checks writes through the cards mount's feeder.
 * @param target The owed-write target.
 * @param source The feeder.
 * @returns The checking target.
 */
function checked(target: OwedTarget, source: Feeder): OwedTarget {
  return heldCards(target, {
    database: database(),
    release,
    feeders: new Map([['cards', { feeder: source }]]),
  });
}

const signal = new AbortController().signal;

describe('heldCards', () => {
  test('sends nothing to a card a person took, notes why on the run, ends the run and counts the write as done', async () => {
    const source = feeder(['k-1'], [ok(new Map([[upstreamId.parse('k-1'), lead]]))]);
    const project = await waitingOnPeople(source.feeder);
    const run = (await runsOf(project))[0]?.id ?? '';
    const sink = recording();
    const written = await checked(sink.target, source.feeder).write(owedOf(run, 'k-1'), signal);
    const skips = await database()
      .selectFrom('step_events')
      .select('data')
      .where('run_id', '=', run)
      .where('type', '=', 'delivery_skipped')
      .execute();
    expect(written).toEqual(ok(undefined));
    expect(sink.sent).toEqual([]);
    expect(skips).toEqual([
      {
        data: {
          mount: 'cards',
          target: 'k-1',
          slot: 'comment:question',
          reason: 'the card is not assigned to EDGAR now',
        },
      },
    ]);
    expect(await statusOf(run)).toBe('cancelled');
  });

  test("sends to a card with Edgar, to one the run's retry chain handed to the member who holds it, and to a card other than the run's own without asking", async () => {
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('s-1'), { kind: 'edgar' }],
      [upstreamId.parse('s-2'), lead],
    ]);
    const source = feeder(['s-1', 's-2'], [ok(answers)]);
    const project = await waitingOnPeople(source.feeder);
    const [withEdgar, handed] = await runsOf(project);
    await database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: 's-2',
        slot: 'status',
        desired: jsonb(handOver('person:lead@example.com')),
        run_id: handed?.id ?? null,
      })
      .execute();
    const retry = await retryOf(handed?.id ?? '');
    const sink = recording();
    const target = checked(sink.target, source.feeder);
    for (const write of [
      owedOf(withEdgar?.id ?? '', 's-1'),
      owedOf(retry, 's-2', 'status'),
      owedOf(withEdgar?.id ?? '', 'filed-1'),
    ])
      expect(await target.write(write, signal)).toEqual(ok(undefined));
    expect(sink.sent).toEqual(['s-1', 's-2', 'filed-1']);
    expect(source.asked).toEqual([['s-1'], ['s-2']]);
    expect(await statusOf(retry)).toBe('waiting');
  });

  test('fails the write unsent, sending nothing, when the tracker cannot tell who has the card', async () => {
    const source = feeder(['f-1'], [err(rateLimited)]);
    const project = await waitingOnPeople(source.feeder);
    const run = (await runsOf(project))[0]?.id ?? '';
    const sink = recording();
    const written = await checked(sink.target, source.feeder).write(owedOf(run, 'f-1'), signal);
    expect(written).toMatchObject({
      ok: false,
      error: { code: 'error_tracker_rate_limited', retry: 'temporary', progress: 'not_sent' },
    });
    expect(sink.sent).toEqual([]);
    expect(await statusOf(run)).toBe('waiting');
  });
});
