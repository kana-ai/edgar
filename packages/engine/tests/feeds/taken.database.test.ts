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
import { pollFeed } from '../../src/feeds/poll';
import { watchedCards } from '../../src/feeds/taken';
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
 * Creates one project with one feed, archiving the feeds of earlier tests, and polls it once so each card starts a run, then puts every run on a question asked in a thread.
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
  await pollFeed(database(), options(source));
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

const lead: Assignee = {
  kind: 'person',
  person: { name: 'Lead', email: 'lead@example.com' },
};

describe('pollFeed on cards a person took', () => {
  test('tells the thread a person took the card and cancels its run, in one update and not a second that it was cancelled, and leaves the cards still with EDGAR or with nobody alone', async () => {
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('c-1'), lead],
      [upstreamId.parse('c-2'), { kind: 'edgar' }],
      [upstreamId.parse('c-3'), { kind: 'nobody' }],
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

  test('cancels the run once a person takes a card an earlier run handed to them, since this run handed it to nobody', async () => {
    const lead3 = { name: 'Lead', email: 'lead@example.com' };
    const answers = new Map<UpstreamId, Assignee>([
      [upstreamId.parse('h-3'), { kind: 'person', person: lead3 }],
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
