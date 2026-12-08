import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  feedPosition,
  microUsd,
  ok,
  runId,
  untrusted,
  upstreamId,
  type Assignee,
  type FeedComment,
  type FeedItem,
  type ProjectId,
  type RunId,
} from '@edgar/core';
import { jsonb, transaction, type JsonValue } from '@edgar/database';
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { settleKept, takeHeld } from '../../src/feeds/comments';
import { claimWriter, releaseWriter } from '../../src/feeds/revisions';
import { pollFeed } from '../../src/feeds/poll';
import { heldSignal, writerSignal } from '../../src/store/signals';
import type { PollOptions } from '../../src/feeds/types';
import type { Routing } from '../../src/feeds/routes';
import { syncFeeds } from '../../src/feeds/sync';
import type { Workflow } from '../../src/steps/define';
import {
  markReplay,
  placeRun,
  release,
  seedProject,
  seedRun,
  seedStep,
  testWorkflow,
} from '../seed';

/** The workflow a revising comment starts in these tests. */
const reviseWorkflow = 'card.revise';

/** The workflow a question starts in these tests. */
const answerWorkflow = 'card.answer';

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

const pullUrl = 'https://forge.example.com/acme/app/pull/7';
const threadKeys = ['author', 'body', 'commentId', 'item', 'runId', 'source', 'trust'];
const workflows: readonly Workflow[] = [
  testWorkflow(),
  { ...testWorkflow(), name: reviseWorkflow, triggers: ['revise'] },
  { ...testWorkflow(), name: answerWorkflow, triggers: ['answer'] },
];

/**
 * Builds a comment written now on the pull request a run opened.
 * @param id The comment id.
 * @param overrides The fields that differ from a team member's comment.
 * @returns The comment.
 */
function comment(id: string, overrides: Partial<FeedComment> = {}): FeedComment {
  return {
    commentId: id,
    on: upstreamId.parse('acme/app#7'),
    onUrl: pullUrl,
    author: { id: 'author-team', email: 'team@example.com' },
    body: untrusted('Please rename the flag.'),
    url: `${pullUrl}#comment-${id}`,
    createdAt: new Date(Date.now() + 60_000).toISOString(),
    source: 'pull',
    ...overrides,
  };
}

/**
 * The sorted keys of a stored run input.
 * @param input The input.
 * @returns Its keys, or none when it is not an object.
 */
function keysOf(input: unknown): string[] {
  return typeof input === 'object' && input !== null ? Object.keys(input).sort() : [];
}

/**
 * The options of one tick over a feeder that answers one page of comments.
 * @param comments The page's comments.
 * @param flows The workflows the worker runs.
 * @param items The page's items.
 * @param kind The extension the feeder comes from, which decides how an author's id maps to a grant.
 * @returns The options.
 */
function options(
  comments: readonly FeedComment[],
  flows: readonly Workflow[] = workflows,
  items: readonly FeedItem[] = [],
  kind = 'cards',
): PollOptions {
  const page = {
    items,
    comments,
    next: feedPosition.parse(crypto.randomUUID()),
    complete: true,
  };
  return {
    feeders: new Map([['cards', { feeder: { poll: async () => ok(page) }, kind }]]),
    workflows: flows,
    access: {
      grants: [
        { email: 'team@example.com', role: 'operator' },
        { email: 'lead@example.com', role: 'operator' },
        { email: 'octo@example.com', role: 'operator', github_id: 4242 },
        { email: 'viewer@example.com', role: 'viewer' },
      ],
      bots: ['edgar@example.com'],
    },
    release,
    budget: microUsd.parse(1_000_000),
    deadlineSeconds: 3600,
    timeoutSeconds: 5,
    maxPages: 1,
    signal: new AbortController().signal,
    kinds: new Map([['cards', kind]]),
  };
}

/**
 * Creates one project with one card feed, the feeds of earlier tests archived.
 * @returns The project id.
 */
async function oneFeed(): Promise<ProjectId> {
  const project = await seedProject(database());
  const feeders = [
    { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker: 'none' },
  ];
  const synced = await transaction(database(), async (open) =>
    ok(await syncFeeds(open, [{ projectId: project, feeders }])),
  );
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
  return project;
}

/**
 * Seeds a card run that opened its pull request and now waits for it to merge, parked after its draft, or running again, as while it decides afresh after a push.
 * @param project The project.
 * @param status waiting, parked or running.
 * @param key The run's trigger key: the card's first run, or a later one.
 * @returns The run id.
 */
async function readyRun(
  project: ProjectId,
  status: 'waiting' | 'parked' | 'running' = 'waiting',
  key: string = 'cards:CARD-1',
): Promise<RunId> {
  const run = await seedRun(database(), project, key);
  const done = { status: 'succeeded', started_at: new Date(), finished_at: new Date() } as const;
  await seedStep(database(), {
    run_id: run,
    name: 'prepare',
    kind: 'local',
    ...done,
    output: { pull: { number: 7, url: pullUrl } },
  });
  const stopped =
    status === 'waiting'
      ? ({
          waiting_on: 'signal',
          wait_signal: 'pull.closed',
          wake_at: sql<Date>`now() + interval '1 day'`,
        } as const)
      : status === 'parked'
        ? { park_reason: 'crash_budget' }
        : {};
  await placeRun(database(), run, 'running');
  await database()
    .updateTable('runs')
    .set({ status, ticket: 'CARD-1', ...stopped })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * The comments kept on a run while it was busy, by comment id.
 * @param run The run.
 * @returns The comment ids.
 */
async function heldOn(run: RunId): Promise<string[]> {
  const rows = await database()
    .selectFrom('signals')
    .select('dedupe_key')
    .where('run_id', '=', run)
    .where('name', '=', heldSignal)
    .orderBy('dedupe_key')
    .execute();
  return rows.map((row) => row.dedupe_key);
}

/**
 * Puts a run at rest in its merge wait.
 * @param run The run.
 * @returns Once it waits.
 */
async function resting(run: RunId): Promise<void> {
  await database()
    .updateTable('runs')
    .set({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: 'pull.closed',
      wake_at: sql<Date>`now() + interval '1 day'`,
    })
    .where('id', '=', run)
    .execute();
}

/**
 * Starts the revision a run owes for the comments kept for it, as the merge wait's watch does.
 * @param run The run.
 * @returns True when a revision started.
 */
async function taking(run: RunId): Promise<boolean> {
  const taken = await transaction(database(), async (open) =>
    ok(await takeHeld(open, run, options([]))),
  );
  if (!taken.ok) throw new Error('the kept comments could not be read');
  return taken.value;
}

/**
 * Waits a while, so another transaction can get as far as it will.
 * @param milliseconds How long.
 * @returns Once the time passed.
 */
async function pause(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Claims a run's branch for a review about to push to it, as the review's claim step does.
 * @param parent The run that opened the pull request.
 * @param writer The review's run.
 * @returns True when the branch is the review's.
 */
async function claiming(parent: RunId, writer: RunId): Promise<boolean> {
  const claimed = await transaction(database(), async (open) =>
    ok((await claimWriter(open, parent, writer, release)) === undefined),
  );
  if (!claimed.ok) throw new Error('the branch could not be claimed');
  return claimed.value;
}

/**
 * Releases a review's claims once its push was handed over, as its hand-over step does.
 * @param writer The review's run.
 * @returns Once released.
 */
async function releasing(writer: RunId): Promise<void> {
  await transaction(database(), async (open) => ok(await releaseWriter(open, writer)));
}

/**
 * Ends a run that ran, as the run machine would.
 * @param run The run.
 * @returns Once it succeeded.
 */
async function ended(run: RunId): Promise<void> {
  await placeRun(database(), run, 'running');
  await moveTo(run, 'succeeded');
}

/**
 * Runs one pass over the comments kept for busy runs that nothing else will take.
 * @returns How many runs they started.
 */
async function settling(): Promise<number> {
  const settled = await settleKept(database(), options([]));
  if (!settled.ok || settled.value.failures.length > 0)
    throw new Error('the kept comments could not be settled');
  return settled.value.started;
}

/**
 * Moves a run to a new state from where it stands, as the run machine would.
 * @param run The run.
 * @param status The new state: ended, or parked after a crash.
 * @returns Once it moved.
 */
async function moveTo(run: RunId, status: 'failed' | 'succeeded' | 'parked'): Promise<void> {
  const failure = {
    code: 'error_base_missing',
    kind: 'not_found',
    message: 'The base is gone.',
    retry: null,
    progress: null,
  };
  const ended =
    status === 'parked'
      ? { park_reason: 'crash_budget' }
      : status === 'failed'
        ? { finished_at: new Date(), failure: jsonb(failure) }
        : { finished_at: new Date() };
  await database()
    .updateTable('runs')
    .set({ status, ...ended })
    .where('id', '=', run)
    .execute();
}

/**
 * Reads the state of each comment kept for a run, by comment id.
 * @param run The run.
 * @returns Each kept comment's id and state.
 */
async function keptStates(run: RunId) {
  return database()
    .selectFrom('signals')
    .select(['dedupe_key', 'status'])
    .where('run_id', '=', run)
    .where('name', '=', heldSignal)
    .orderBy('dedupe_key')
    .execute();
}

/**
 * Seeds the first run of card CARD-1, ended.
 * @param project The project.
 * @returns The run id.
 */
async function endedRun(project: ProjectId): Promise<RunId> {
  const run = await seedRun(database(), project, 'cards:CARD-1');
  await placeRun(database(), run, 'running');
  await database()
    .updateTable('runs')
    .set({ status: 'succeeded', ticket: 'CARD-1', finished_at: new Date() })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Makes a run the retry of another, from a later stage.
 * @param retry The retry.
 * @param of The run it retries.
 * @returns Once it retries that run.
 */
async function retries(retry: RunId, of: RunId): Promise<void> {
  await database()
    .updateTable('runs')
    .set({ retry_of: of, retry_from_stage: 3 })
    .where('id', '=', retry)
    .execute();
}

/**
 * Polls the project's only feed once, due now.
 * @param project The project.
 * @param comments The page's comments.
 * @param flows The workflows the worker runs.
 * @param items The page's items.
 * @param kind The extension the feeder comes from.
 * @returns The tick's started count.
 */
async function poll(
  project: ProjectId,
  comments: readonly FeedComment[],
  flows: readonly Workflow[] = workflows,
  items: readonly FeedItem[] = [],
  kind = 'cards',
): Promise<number> {
  await sql`UPDATE cursors SET due_at = now() - interval '1 second' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${project} AND feeds.archived_at IS NULL`.execute(
    database(),
  );
  const tick = await pollFeed(database(), options(comments, flows, items, kind));
  return tick.ok ? (tick.value?.started ?? -1) : -1;
}

/**
 * Reads the runs a project's comments started, with their input, and the signals each was sent.
 * @param project The project.
 * @returns The workflows, trigger keys and inputs, and the signals by name and dedupe key.
 */
async function startedFor(project: ProjectId) {
  const runs = await database()
    .selectFrom('runs')
    .select(['id', 'workflow', 'trigger_key', 'input'])
    .where('project_id', '=', project)
    .where('workflow', 'in', [reviseWorkflow, answerWorkflow])
    .orderBy('trigger_key')
    .execute();
  const signals = await database()
    .selectFrom('signals')
    .select(['name', 'dedupe_key'])
    .where(
      'run_id',
      'in',
      runs.map((run) => run.id).concat(['00000000-0000-7000-8000-000000000000']),
    )
    .orderBy('dedupe_key')
    .execute();
  return { runs, signals };
}

/**
 * Signs a member in with an address; each test that signs one in lets them leave before it ends, so the next test starts with nobody signed in under it.
 * @param email The address they signed in with, lowercase as members hold it.
 * @returns Their member id.
 */
async function signIn(email: string): Promise<string> {
  const row = await database()
    .insertInto('members')
    .values({ identity: `acme-${crypto.randomUUID()}`, email, display_name: 'Acme Person' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Lets a member leave the workspace.
 * @param member The member.
 * @returns Once they left.
 */
async function leave(member: string): Promise<void> {
  await database()
    .updateTable('members')
    .set({ archived_at: sql`now()` })
    .where('id', '=', member)
    .execute();
}

/**
 * Finishes every unfinished revise run of a project, so the run it revised rests again and the next comment starts its own revision.
 * @param project The project.
 * @returns Once each has succeeded.
 */
async function revisionsDone(project: ProjectId): Promise<void> {
  const open = await database()
    .selectFrom('runs')
    .select('id')
    .where('project_id', '=', project)
    .where('trigger_key', 'like', 'revise:%')
    .where('status', 'not in', ['succeeded', 'failed', 'cancelled'])
    .execute();
  for (const run of open) {
    await placeRun(database(), runId.parse(run.id), 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'succeeded', finished_at: new Date() })
      .where('id', '=', run.id)
      .execute();
  }
}

/**
 * Reads whom a project's runs of some trigger keys record as their requester, oldest first.
 * @param project The project.
 * @param keys The start of their trigger keys.
 * @returns Each run's trigger key and requester.
 */
async function requesters(project: ProjectId, keys: string) {
  return database()
    .selectFrom('runs')
    .select(['trigger_key', 'requested_by'])
    .where('project_id', '=', project)
    .where('trigger_key', 'like', `${keys}%`)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/**
 * Moves a run to a new project that reads no feed of its mount, as a move there leaves it: under the same feed, which `feed_project` names with its project.
 * @param run The run.
 * @param home The project that owns the feed.
 * @returns The project the run moved to.
 */
async function movedOut(run: RunId, home: ProjectId): Promise<ProjectId> {
  const away = await seedProject(database());
  await database()
    .updateTable('runs')
    .set((row) => ({
      project_id: away,
      settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: home })}`,
    }))
    .where('id', '=', run)
    .execute();
  return away;
}

describe('a comment on a card moved to a project that reads no feed of its mount', () => {
  test('starts a revise run of the moved run, in the project it moved to', async () => {
    const home = await oneFeed();
    const parent = await readyRun(home);
    const away = await movedOut(parent, home);
    expect(await poll(home, [comment('mv1')])).toBe(1);
    expect((await startedFor(away)).runs).toMatchObject([
      { trigger_key: 'revise:mv1', input: { runId: parent } },
    ]);
  });

  test('names the feed that owns the moved run on the revise run, so its card still moves by that feed', async () => {
    const home = await oneFeed();
    const parent = await readyRun(home);
    const away = await movedOut(parent, home);
    await poll(home, [comment('mv3')]);
    const revise = await database()
      .selectFrom('runs')
      .select('settings')
      .where('project_id', '=', away)
      .where('trigger_key', '=', 'revise:mv3')
      .executeTakeFirstOrThrow();
    expect(revise.settings).toMatchObject({ feed: 'cards', feed_project: home });
  });

  test('starts the answer run of a mention on the moved card in the project it moved to, under the feed that owns it', async () => {
    const home = await oneFeed();
    const run = await seedRun(database(), home, 'cards:CARD-9');
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ ticket: 'CARD-9', settings: jsonb({ mode: 'feeder_team', feed: 'cards' }) })
      .where('id', '=', run)
      .execute();
    const away = await movedOut(run, home);
    const asked = comment('mv4', {
      on: upstreamId.parse('CARD-9'),
      source: 'card',
      body: untrusted('@edgar where does this stand?'),
    });
    await poll(home, [asked]);
    const answer = await database()
      .selectFrom('runs')
      .select(['project_id', 'settings'])
      .where('trigger_key', '=', 'answer:mv4')
      .executeTakeFirstOrThrow();
    expect(answer).toMatchObject({
      project_id: away,
      settings: { feed: 'cards', feed_project: home },
    });
  });

  test('answers the open question of the moved run', async () => {
    const home = await oneFeed();
    const run = await seedRun(database(), home, 'cards:CARD-1');
    const question = await seedStep(database(), {
      run_id: run,
      name: 'prepare',
      kind: 'wait',
      status: 'waiting',
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    await movedOut(run, home);
    const onCard = { on: upstreamId.parse('CARD-1'), source: 'card' } as const;
    await poll(home, [comment('mv2', onCard)]);
    const signals = await database()
      .selectFrom('signals')
      .select('dedupe_key')
      .where('run_id', '=', run)
      .execute();
    expect(signals).toEqual([{ dedupe_key: `question:${question}` }]);
  });
});

describe('comments', () => {
  test("skips a comment Edgar wrote by the id its write got back, written through another mount's key, while a person's reply that quotes it starts its revise run, though another extension holds Edgar's comment of the same id", async () => {
    const project = await oneFeed();
    await readyRun(project);
    await database()
      .insertInto('own_comments')
      .values([
        { comment: 'c-own-1', tracker: 'cards' },
        { comment: 'c-quote-1', tracker: 'other-extension' },
      ])
      .execute();
    const own = comment('c-own-1', { body: untrusted('Done. @edgar can rename the flag.') });
    const quoted = comment('c-quote-1', {
      body: untrusted('> Done. @edgar can rename the flag.\n\nPlease rename it.'),
      createdAt: new Date(Date.now() + 120_000).toISOString(),
    });
    expect(await poll(project, [own, quoted])).toBe(1);
    const { runs } = await startedFor(project);
    expect(runs.map((run) => run.trigger_key)).toEqual(['revise:c-quote-1']);
    const stored = await database()
      .selectFrom('feed_items')
      .select('upstream_id')
      .where('upstream_id', 'in', ['comment:c-own-1', 'comment:c-quote-1'])
      .execute();
    expect(stored.map((row) => row.upstream_id)).toEqual(['comment:c-quote-1']);
  });

  test('gives a revise run the card Edgar filed for the run it revises, so its writes reach that card', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const filed = { tracker: 'board', card: 'card-filed-1' };
    await sql`UPDATE runs SET settings = settings || ${jsonb(filed)} WHERE id = ${parent}`.execute(
      database(),
    );
    expect(await poll(project, [comment('c71')])).toBe(1);
    const revise = await database()
      .selectFrom('runs')
      .select('settings')
      .where('project_id', '=', project)
      .where('trigger_key', '=', 'revise:c71')
      .executeTakeFirst();
    expect(revise?.settings).toMatchObject(filed);
  });

  test("on a held draft's question, asked while its run still watches the pull request, a reply naming an answer answers it, and any other reply revises the pull request", async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const question = await seedStep(database(), {
      run_id: parent,
      name: 'held',
      kind: 'wait',
      status: 'waiting',
      seq: 1,
    });
    const options = [
      { optionId: 'mark_ready', label: 'Checked, mark it ready' },
      { optionId: 'close_pull', label: 'Close the pull request' },
    ];
    await database()
      .insertInto('questions')
      .values({
        run_id: parent,
        wait_step: 'held',
        prompt: 'Did a person run the checks?',
        options: JSON.stringify(options),
      })
      .execute();
    await database()
      .updateTable('runs')
      .set({ waiting_on: 'person' })
      .where('id', '=', parent)
      .execute();
    expect(await poll(project, [comment('c41')])).toBe(1);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual(['revise:c41']);
    await revisionsDone(project);
    await poll(project, [comment('c42', { body: untrusted('Checked, mark it ready') })]);
    const signals = await database()
      .selectFrom('signals')
      .select(['name', 'dedupe_key', 'payload'])
      .where('run_id', '=', parent)
      .execute();
    expect(signals).toEqual([
      {
        name: 'pull.closed',
        dedupe_key: `question:${question}`,
        payload: { answer: 'mark_ready', by: 'author-team' },
      },
    ]);
  });

  test("starts one revise run per team member's comment on a ready run's pull request, in the flows' input shape", async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const first = await poll(project, [comment('c1')]);
    await revisionsDone(project);
    const later = await poll(project, [comment('c1'), comment('c2')]);
    const { runs, signals } = await startedFor(project);
    expect([first, later]).toEqual([1, 1]);
    expect(runs.map((run) => run.trigger_key)).toEqual(['revise:c1', 'revise:c2']);
    expect(runs[0]).toMatchObject({
      workflow: reviseWorkflow,
      input: {
        trust: 'team',
        commentId: 'c1',
        author: { id: 'author-team', email: 'team@example.com' },
        source: 'pull',
        runId: parent,
        item: { mount: 'cards', upstreamId: 'acme/app#7', url: pullUrl },
      },
    });
    expect(keysOf(runs[0]?.input)).toEqual(threadKeys);
    expect(JSON.stringify(runs[0]?.input)).toContain('<<<data-');
    expect(signals).toEqual([]);
  });

  test("carries the revised run's card key into the revise run, so the run list names the card", async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    await database()
      .updateTable('runs')
      .set({ input: jsonb({ item: { key: 'CARD-1' } }) })
      .where('id', '=', parent)
      .execute();
    expect(await poll(project, [comment('c40')])).toBe(1);
    const { runs } = await startedFor(project);
    expect(runs[0]?.input).toMatchObject({
      item: { mount: 'cards', upstreamId: 'acme/app#7', url: pullUrl, key: 'CARD-1' },
    });
  });

  test('starts one revise run for the review comments a poll sees on one pull request, keyed on the newest', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
    const newer = comment('c12', {
      body: untrusted('And drop the log line.'),
      createdAt: soon(120),
    });
    const older = comment('c11', { createdAt: soon(60) });
    expect(await poll(project, [newer, older])).toBe(1);
    const { runs } = await startedFor(project);
    expect(runs.map((run) => run.trigger_key)).toEqual(['revise:c12']);
    expect(runs[0]?.input).toMatchObject({ commentId: 'c12' });
    const body = JSON.stringify(runs[0]?.input);
    expect(body.indexOf('comment c11')).toBeGreaterThan(-1);
    expect(body.indexOf('comment c12')).toBeGreaterThan(body.indexOf('comment c11'));
    const linked = await database()
      .selectFrom('feed_items')
      .select('run_id')
      .where('upstream_id', 'in', ['comment:c11', 'comment:c12'])
      .execute();
    expect(linked).toEqual([{ run_id: runs[0]?.id ?? '' }, { run_id: runs[0]?.id ?? '' }]);
  });

  test("never revises a run of a workflow that is not revisable, such as a review of a person's pull request", async () => {
    const project = await oneFeed();
    await readyRun(project, 'parked');
    const [first, ...rest] = workflows;
    if (first === undefined) throw new Error('no test workflow');
    const flows = [{ ...first, revisable: false }, ...rest];
    const onCard = comment('c4', {
      on: upstreamId.parse('CARD-1'),
      onUrl: 'https://tracker.example.com/CARD-1',
    });
    await poll(project, [onCard], flows);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual([]);
  });

  test('revises a run parked after its draft for a comment on its card', async () => {
    const project = await oneFeed();
    await readyRun(project, 'parked');
    const onCard = comment('c3', {
      on: upstreamId.parse('CARD-1'),
      onUrl: 'https://tracker.example.com/CARD-1',
    });
    expect(await poll(project, [onCard])).toBe(1);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual(['revise:c3']);
  });

  test('keeps a comment for a run busy in CI, a CI repair or a catch-up, and starts no revision beside it', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    expect(await poll(project, [comment('c5')])).toBe(0);
    expect((await startedFor(project)).runs).toEqual([]);
    expect(await heldOn(parent)).toEqual(['c5']);
  });

  test('starts the revision from every comment kept while the run was busy once it rests in its merge wait, and only once', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    await poll(project, [
      comment('c5'),
      comment('c6', { body: untrusted('Also drop the log line.') }),
    ]);
    expect(await taking(parent)).toBe(false);
    await resting(parent);
    expect(await taking(parent)).toBe(true);
    const { runs } = await startedFor(project);
    expect(runs.map((run) => run.trigger_key)).toEqual(['revise:c6']);
    expect(JSON.stringify(runs[0]?.input)).toContain('Also drop the log line.');
    expect(JSON.stringify(runs[0]?.input)).toContain('Please rename the flag.');
    expect(await taking(parent)).toBe(false);
  });

  test('keeps a comment that comes while a revision of the run is under way, so two revisions never push to one branch at once', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    expect(await poll(project, [comment('c7')])).toBe(1);
    expect(await poll(project, [comment('c8')])).toBe(0);
    expect(await heldOn(parent)).toEqual(['c8']);
    expect(await taking(parent)).toBe(false);
    await revisionsDone(project);
    expect(await taking(parent)).toBe(true);
    const keys = (await startedFor(project)).runs.map((run) => run.trigger_key);
    expect(keys).toEqual(['revise:c7', 'revise:c8']);
  });

  test("claims a run's branch for a review only while the run rests with no revision or other review writing, its own earlier claim aside", async () => {
    const project = await oneFeed();
    const busy = await readyRun(project, 'running', 'cards:CARD-2');
    const review = await seedRun(database(), project, 'pull:7');
    expect(await claiming(busy, review)).toBe(false);
    const parent = await readyRun(project);
    expect(await poll(project, [comment('w1')])).toBe(1);
    expect(await claiming(parent, review)).toBe(false);
    await revisionsDone(project);
    expect(await claiming(parent, review)).toBe(true);
    expect(await claiming(parent, review)).toBe(true);
    const other = await seedRun(database(), project, 'pull:7:again');
    expect(await claiming(parent, other)).toBe(false);
    await ended(review);
    expect(await claiming(parent, other)).toBe(true);
  });

  test('frees the branch once a review handed its push over, though the review goes on waiting on a person, and a later round of it claims again', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const review = await seedRun(database(), project, 'pull:7');
    await placeRun(database(), review, 'waiting');
    expect(await claiming(parent, review)).toBe(true);
    expect(await claiming(parent, review)).toBe(true);
    const other = await seedRun(database(), project, 'pull:7:other');
    expect(await claiming(parent, other)).toBe(false);
    await releasing(review);
    expect(await poll(project, [comment('w3')])).toBe(1);
    await revisionsDone(project);
    expect(await claiming(parent, review)).toBe(true);
    expect(await claiming(parent, other)).toBe(false);
    const keys = await database()
      .selectFrom('signals')
      .select(['dedupe_key', 'status'])
      .where('run_id', '=', parent)
      .where('name', '=', writerSignal)
      .orderBy('dedupe_key')
      .execute();
    expect(keys).toEqual([
      { dedupe_key: `${review}:1`, status: 'taken' },
      { dedupe_key: `${review}:2`, status: 'kept' },
    ]);
  });

  test("never lets a review parked after a crash hold a run's branch", async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const review = await seedRun(database(), project, 'pull:7');
    expect(await claiming(parent, review)).toBe(true);
    await placeRun(database(), review, 'running');
    await moveTo(review, 'parked');
    expect(await poll(project, [comment('w4')])).toBe(1);
    expect(await heldOn(parent)).toEqual([]);
  });

  test('keeps a comment that comes while a review claimed the branch, and starts its revision once the review ended', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project);
    const review = await seedRun(database(), project, 'pull:7');
    expect(await claiming(parent, review)).toBe(true);
    expect(await poll(project, [comment('w2')])).toBe(0);
    expect(await heldOn(parent)).toEqual(['w2']);
    expect(await taking(parent)).toBe(false);
    await ended(review);
    expect(await taking(parent)).toBe(true);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual(['revise:w2']);
  });

  test.each(['failed', 'succeeded'] as const)(
    'acts once on the comments kept for a run that %s while busy, as on comments on an ended run',
    async (status) => {
      const project = await oneFeed();
      const parent = await readyRun(project, 'running');
      const asks = comment(`k1-${status}`, { body: untrusted('@edgar why the delay?') });
      await poll(project, [asks, comment(`k2-${status}`)]);
      expect(await heldOn(parent)).toEqual([`k1-${status}`, `k2-${status}`]);
      await moveTo(parent, status);
      expect(await settling()).toBe(1);
      expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual([
        `answer:k1-${status}`,
      ]);
      expect((await keptStates(parent)).map((row) => row.status)).toEqual(['taken', 'taken']);
      expect(await settling()).toBe(0);
    },
  );

  test('never answers the question of a run started after a comment was kept, though that run waits on a person', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    const onCard = { on: upstreamId.parse('CARD-1'), source: 'card' } as const;
    await poll(project, [comment('stale', onCard)]);
    expect(await heldOn(parent)).toEqual(['stale']);
    await moveTo(parent, 'failed');
    const next = await seedRun(database(), project, 'cards:CARD-1:recurrence:1');
    await seedStep(database(), { run_id: next, name: 'prepare', kind: 'wait', status: 'waiting' });
    await placeRun(database(), next, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', next)
      .execute();
    await settling();
    const answers = await database()
      .selectFrom('signals')
      .select('dedupe_key')
      .where('run_id', '=', next)
      .execute();
    expect(answers).toEqual([]);
    expect(await keptStates(parent)).toEqual([{ dedupe_key: 'stale', status: 'taken' }]);
  });

  test('a run whose kept comments fail to settle is reported and stays kept, and the other runs settle', async () => {
    const project = await oneFeed();
    const failing = await readyRun(project, 'running');
    await poll(project, [comment('boom', { body: untrusted('@edgar why the delay?') })]);
    await moveTo(failing, 'failed');
    const settles = await readyRun(project, 'running', 'card:second');
    await poll(project, [comment('fine', { body: untrusted('@edgar and this one?') })]);
    await moveTo(settles, 'failed');
    await asOwner(database(), async (open) => {
      await sql`CREATE FUNCTION refuse_boom() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.trigger_key = 'answer:boom' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`.execute(
        open,
      );
      await sql`CREATE TRIGGER refuse_boom BEFORE INSERT ON runs FOR EACH ROW EXECUTE FUNCTION refuse_boom()`.execute(
        open,
      );
    });
    const settled = await settleKept(database(), options([]));
    await asOwner(database(), async (open) => {
      await sql`DROP TRIGGER refuse_boom ON runs`.execute(open);
      await sql`DROP FUNCTION refuse_boom()`.execute(open);
    });
    expect(settled.ok && settled.value.started).toBe(1);
    expect(settled.ok && settled.value.failures).toMatchObject([{ runId: failing, stage: 'kept' }]);
    expect(await keptStates(failing)).toEqual([{ dedupe_key: 'boom', status: 'kept' }]);
    expect(await keptStates(settles)).toEqual([{ dedupe_key: 'fine', status: 'taken' }]);
  });

  test('carries the comments kept for a run to the retry that holds its pull request, which takes them once it rests', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    await poll(project, [comment('k3')]);
    await moveTo(parent, 'failed');
    const retry = await readyRun(project, 'running', `retry:${parent}:1:3`);
    await retries(retry, parent);
    expect(await settling()).toBe(0);
    expect(await keptStates(parent)).toEqual([{ dedupe_key: 'k3', status: 'kept' }]);
    await resting(retry);
    expect(await taking(retry)).toBe(true);
    expect((await startedFor(project)).runs).toMatchObject([
      { trigger_key: 'revise:k3', input: { runId: retry } },
    ]);
    expect(await keptStates(parent)).toEqual([{ dedupe_key: 'k3', status: 'taken' }]);
  });

  test('a parked run takes the comments kept for it on the next pass, with no newer comment', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    await poll(project, [comment('k4')]);
    await moveTo(parent, 'parked');
    expect(await settling()).toBe(1);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual(['revise:k4']);
    expect(await settling()).toBe(0);
  });

  test('a newer comment on a parked run comes after the comments kept for it, in one revision', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
    await poll(project, [comment('k5', { createdAt: soon(60) })]);
    await moveTo(parent, 'parked');
    const newer = comment('k6', { body: untrusted('Also drop the log.'), createdAt: soon(120) });
    expect(await poll(project, [newer])).toBe(1);
    const { runs } = await startedFor(project);
    expect(runs.map((run) => run.trigger_key)).toEqual(['revise:k6']);
    const text = JSON.stringify(runs[0]?.input);
    expect(text.indexOf('Please rename the flag.')).toBeLessThan(
      text.indexOf('Also drop the log.'),
    );
    expect(text.indexOf('Please rename the flag.')).toBeGreaterThan(-1);
    expect(await keptStates(parent)).toEqual([{ dedupe_key: 'k5', status: 'taken' }]);
  });

  test('a comment read while another transaction starts a revision of the same run waits for it, then is kept, so only one revision starts', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'running');
    await poll(project, [comment('k7')]);
    await resting(parent);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let took = false;
    const first = transaction(database(), async (open) => {
      took = await takeHeld(open, parent, options([]));
      await gate;
      return ok(undefined);
    });
    while (!took) await pause(10);
    let second = false;
    const polled = poll(project, [comment('k8')]).then((started) => {
      second = true;
      return started;
    });
    await pause(300);
    expect(second).toBe(false);
    release();
    await first;
    expect(await polled).toBe(0);
    expect((await startedFor(project)).runs.map((run) => run.trigger_key)).toEqual(['revise:k7']);
    expect(await heldOn(parent)).toEqual(['k7', 'k8']);
  });

  test("revises the card's next run for a comment on its card once its first run ended", async () => {
    const project = await oneFeed();
    await endedRun(project);
    const next = await readyRun(project, 'parked', 'cards:CARD-1:recurrence:1');
    const onCard = comment('c51', {
      on: upstreamId.parse('CARD-1'),
      onUrl: 'https://tracker.example.com/CARD-1',
    });
    expect(await poll(project, [onCard])).toBe(1);
    expect((await startedFor(project)).runs).toMatchObject([
      { trigger_key: 'revise:c51', input: { runId: next } },
    ]);
  });

  test("revises a retry of the card's run for a comment on its card, and never a retry of another source's ticket", async () => {
    const project = await oneFeed();
    const ended = await endedRun(project);
    const retry = await readyRun(project, 'parked', `retry:${ended}:1:3`);
    await retries(retry, ended);
    await database()
      .updateTable('runs')
      .set({ input: jsonb({ item: { key: 'APP-9' } }) })
      .where('id', '=', ended)
      .execute();
    const onCard = comment('c53', {
      on: upstreamId.parse('CARD-1'),
      onUrl: 'https://tracker.example.com/CARD-1',
    });
    expect(await poll(project, [onCard])).toBe(1);
    expect((await startedFor(project)).runs).toMatchObject([
      { trigger_key: 'revise:c53', input: { runId: retry, item: { key: 'APP-9' } } },
    ]);
    const elsewhere = await oneFeed();
    const other = await seedRun(database(), elsewhere, 'other:CARD-1');
    await retries(await readyRun(elsewhere, 'parked', `retry:${other}:1:3`), other);
    expect(await poll(elsewhere, [{ ...onCard, commentId: 'c54' }])).toBe(0);
    expect((await startedFor(elsewhere)).runs).toEqual([]);
  });

  test("answers the open question of the card's next run once its first run ended", async () => {
    const project = await oneFeed();
    const first = await endedRun(project);
    const run = await seedRun(database(), project, 'cards:CARD-1:recurrence:1');
    const question = await seedStep(database(), {
      run_id: run,
      name: 'prepare',
      kind: 'wait',
      status: 'waiting',
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    const onCard = { on: upstreamId.parse('CARD-1'), source: 'card' } as const;
    expect(await poll(project, [comment('c52', onCard)])).toBe(0);
    const signals = await database()
      .selectFrom('signals')
      .select(['run_id', 'dedupe_key'])
      .where('run_id', 'in', [first, run])
      .execute();
    expect(signals).toEqual([{ run_id: run, dedupe_key: `question:${question}` }]);
  });

  describe('a mention on a card whose item starts a run in the same page', () => {
    const ask = untrusted('@edgar please review this pull request');
    const card = (id: string, comments?: readonly string[]): FeedItem => ({
      upstreamId: upstreamId.parse(id),
      version: '2099-01-01T00:00:00.000Z',
      author: { id: 'author-team', email: 'team@example.com' },
      title: untrusted('Upgrade the backup tool'),
      body: untrusted('Please upgrade it.'),
      labels: ['bug'],
      url: `https://tracker.example.com/${id}`,
      state: 'open',
      assignedToEdgar: true,
      ...(comments === undefined ? {} : { comments: comments.map((text) => untrusted(text)) }),
    });
    const on = (id: string, commentId: string) =>
      comment(commentId, {
        on: upstreamId.parse(id),
        onUrl: `https://tracker.example.com/${id}`,
        body: ask,
        source: 'card',
      });
    const runsOf = (project: ProjectId) =>
      database()
        .selectFrom('runs')
        .select(['workflow', 'ticket', 'input'])
        .where('project_id', '=', project)
        .orderBy('workflow')
        .execute();

    test("starts no answer run when the card's run carries the mention, so one request starts one run", async () => {
      const project = await oneFeed();
      expect(await poll(project, [on('CARD-W', 'w1')], workflows, [card('CARD-W', [ask])])).toBe(1);
      const runs = await runsOf(project);
      expect(runs.map((run) => [run.workflow, run.ticket])).toEqual([['test.flow', 'CARD-W']]);
      expect(JSON.stringify(runs[0]?.input)).toContain('please review this pull request');
    });

    test("still starts the answer run when the card's run does not carry the mention", async () => {
      const project = await oneFeed();
      expect(await poll(project, [on('CARD-X', 'x1')], workflows, [card('CARD-X')])).toBe(2);
      const runs = await runsOf(project);
      expect(runs.map((run) => run.workflow)).toEqual([answerWorkflow, 'test.flow']);
    });

    test('still starts the answer run when the run carries only a shorter comment that this one begins with', async () => {
      const project = await oneFeed();
      expect(
        await poll(project, [on('CARD-P', 'p1')], workflows, [card('CARD-P', ['@edgar'])]),
      ).toBe(2);
      const runs = await runsOf(project);
      expect(runs.map((run) => run.workflow)).toEqual([answerWorkflow, 'test.flow']);
    });

    test('still answers a mention on another card of the same page', async () => {
      const project = await oneFeed();
      const items = [card('CARD-Y', [ask])];
      expect(await poll(project, [on('CARD-Z', 'z1')], workflows, items)).toBe(2);
      const runs = await runsOf(project);
      expect(runs.map((run) => [run.workflow, run.ticket])).toEqual([
        [answerWorkflow, 'CARD-Z'],
        ['test.flow', 'CARD-Y'],
      ]);
    });
  });

  test('answers a mention, fenced, and never revises for an outside author or acts on Edgar or old comments', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const outside = { id: 'author-outside', email: 'someone@example.org' };
    const asks = untrusted('@Edgar why is this slow?');
    const comments = [
      comment('c4', { author: outside, body: untrusted('Please rename the flag.') }),
      comment('c5', { author: outside, body: asks }),
      comment('c6', { author: { id: 'bot', email: 'edgar@example.com' }, body: asks }),
      comment('c7', { body: untrusted(`@edgar <!-- edgar:op=1 --> ${asks}`), author: outside }),
      comment('c8', { author: outside, body: asks, createdAt: '2000-01-01T00:00:00.000Z' }),
    ];
    expect([await poll(project, comments), await poll(project, comments)]).toEqual([1, 0]);
    const { runs } = await startedFor(project);
    expect(runs).toMatchObject([
      {
        workflow: answerWorkflow,
        trigger_key: 'answer:c5',
        input: {
          trust: 'outside',
          commentId: 'c5',
          source: 'pull',
          item: { mount: 'cards', upstreamId: 'acme/app#7', url: pullUrl },
        },
      },
    ]);
    expect(keysOf(runs[0]?.input)).toEqual(threadKeys.filter((key) => key !== 'runId'));
    expect(JSON.stringify(runs[0]?.input)).toContain('<<<data-');
  });

  test('answers the open question of a run on its card once, whichever answer comes first', async () => {
    const project = await oneFeed();
    const run = await seedRun(database(), project, 'cards:CARD-1');
    const question = await seedStep(database(), {
      run_id: run,
      name: 'prepare',
      kind: 'wait',
      status: 'waiting',
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    const onCard = { on: upstreamId.parse('CARD-1'), source: 'card' } as const;
    const answers = [comment('c9', onCard), comment('c10', onCard)];
    expect([await poll(project, answers), await poll(project, answers)]).toEqual([0, 0]);
    const signals = await database()
      .selectFrom('signals')
      .select(['name', 'dedupe_key', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(signals).toMatchObject([
      {
        name: 'review',
        dedupe_key: `question:${question}`,
        payload: { commentId: 'c9', questionId: question, runId: run, source: 'card' },
      },
    ]);
    expect((await startedFor(project)).runs).toEqual([]);
  });

  test('never answers a run that waits on its budget with a comment, so only the budget answer settles it', async () => {
    const project = await oneFeed();
    const run = await seedRun(database(), project, 'cards:CARD-1');
    await seedStep(database(), { run_id: run, name: 'prepare', kind: 'agent', status: 'running' });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'budget' })
      .where('id', '=', run)
      .execute();
    await poll(project, [comment('c53', { on: upstreamId.parse('CARD-1'), source: 'card' })]);
    const signals = await database()
      .selectFrom('signals')
      .select('dedupe_key')
      .where('run_id', '=', run)
      .execute();
    expect(signals).toEqual([]);
  });

  test('answers a question with answers as the web app does, naming who answered and, for a reply in a thread, the comment it answers: the answer a reply names with its instruction, or the instruction alone', async () => {
    const project = await oneFeed();
    const options = [
      { optionId: 'one_more_round', label: 'One more round' },
      { optionId: 'stop', label: 'Stop' },
    ];
    const parked = async (ticket: string): Promise<{ run: RunId; question: string }> => {
      const run = await seedRun(database(), project, `cards:${ticket}`);
      const question = await seedStep(database(), {
        run_id: run,
        name: 'blocked',
        kind: 'wait',
        status: 'waiting',
      });
      await database()
        .insertInto('questions')
        .values({
          run_id: run,
          wait_step: 'blocked',
          prompt: 'Should I try one more round, or stop?',
          options: JSON.stringify(options),
        })
        .execute();
      await placeRun(database(), run, 'running');
      await database()
        .updateTable('runs')
        .set({ status: 'waiting', ticket, waiting_on: 'person', wait_signal: 'blocked' })
        .where('id', '=', run)
        .execute();
      return { run, question };
    };
    const named = await parked('CARD-2');
    const alone = await parked('CARD-4');
    const threaded = await parked('CARD-6');
    const reply = (id: string, ticket: string, body: string) =>
      comment(id, { on: upstreamId.parse(ticket), source: 'card', body: untrusted(body) });
    const quoting = reply('c19', 'CARD-2', '> Should I try one more round, or stop?');
    expect(await poll(project, [quoting])).toBe(0);
    const answers = [
      reply(
        'c21',
        'CARD-2',
        '> Should I try one more round, or stop?\n\nOne more round\nUse Go 1.27.2',
      ),
      reply('c22', 'CARD-4', 'Use Go 1.27.2 instead'),
      { ...reply('c23', 'CARD-6', 'Stop'), replyTo: 'c20' },
    ];
    expect(await poll(project, answers)).toBe(0);
    const kept = await database()
      .selectFrom('signals')
      .select('answered')
      .where('run_id', 'in', [alone.run, threaded.run])
      .orderBy('dedupe_key')
      .execute();
    expect(kept.map((signal) => signal.answered)).toEqual([
      { email: 'team@example.com', answer: 'Use Go 1.27.2 instead' },
      { email: 'team@example.com', answer: 'Stop' },
    ]);
    const signals = await database()
      .selectFrom('signals')
      .select(['run_id', 'name', 'dedupe_key', 'payload'])
      .where('run_id', 'in', [named.run, alone.run, threaded.run])
      .orderBy('dedupe_key')
      .execute();
    expect(signals).toEqual([
      {
        run_id: named.run,
        name: 'blocked',
        dedupe_key: `question:${named.question}`,
        payload: { answer: 'one_more_round', text: 'Use Go 1.27.2', by: 'author-team' },
      },
      {
        run_id: alone.run,
        name: 'blocked',
        dedupe_key: `question:${alone.question}`,
        payload: { text: 'Use Go 1.27.2 instead', by: 'author-team' },
      },
      {
        run_id: threaded.run,
        name: 'blocked',
        dedupe_key: `question:${threaded.question}`,
        payload: { answer: 'stop', by: 'author-team', thread: 'c20' },
      },
    ]);
  });

  test("answers a revise run's open question with a reply on its card from the same feed", async () => {
    const project = await oneFeed();
    const run = await seedRun(database(), project, 'revise:c30');
    const question = await seedStep(database(), {
      run_id: run,
      name: 'question',
      kind: 'wait',
      status: 'waiting',
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({
        status: 'waiting',
        ticket: 'CARD-3',
        waiting_on: 'person',
        wait_signal: 'question',
        settings: JSON.stringify({ mode: 'feeder_team', feed: 'cards', tracker: 'none' }),
      })
      .where('id', '=', run)
      .execute();
    const reply = comment('c31', { on: upstreamId.parse('CARD-3'), source: 'card' });
    expect(await poll(project, [reply])).toBe(0);
    const signals = await database()
      .selectFrom('signals')
      .select(['dedupe_key', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(signals).toMatchObject([
      { dedupe_key: `question:${question}`, payload: { commentId: 'c31', questionId: question } },
    ]);
  });
});

/**
 * A comment on a card that asks Edgar to take it.
 * @param id The comment id.
 * @param card The card's upstream id.
 * @param overrides The fields that differ from a team member's request.
 * @returns The comment.
 */
function request(id: string, card: string, overrides: Partial<FeedComment> = {}): FeedComment {
  return comment(id, {
    on: upstreamId.parse(card),
    onUrl: `https://tracker.example.com/${card}`,
    body: untrusted('@edgar-bot please fix this'),
    source: 'card',
    adopt: true,
    ...overrides,
  });
}

/**
 * Reads the owed writes of one card.
 * @param card The card's upstream id.
 * @returns Each write's mount, slot, desired value, version and run.
 */
async function owedFor(card: string) {
  return database()
    .selectFrom('owed_writes')
    .select(['extension', 'slot', 'desired', 'version', 'run_id'])
    .where('target', '=', card)
    .execute();
}

/**
 * Creates two projects that both read the mount cards, and the routing that shares it.
 * @returns The projects and the routes.
 */
async function sharedFeeds() {
  const first = await seedProject(database());
  const second = await seedProject(database());
  const feeders = [
    { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker: 'none' },
  ];
  await transaction(database(), async (open) =>
    ok(
      await syncFeeds(open, [
        { projectId: first, feeders },
        { projectId: second, feeders },
      ]),
    ),
  );
  const rows = await database()
    .selectFrom('projects')
    .select(['id', 'slug'])
    .where('id', 'in', [first, second])
    .orderBy(sql`array_position(${[first, second]}::uuid[], id)`)
    .execute();
  const projects = rows.map((row) => ({ name: row.slug, names: [row.slug] }));
  const routes: ReadonlyMap<string, Routing> = new Map([['cards', { projects }]]);
  return { first, second, routes };
}

/**
 * Polls both feeds of a shared mount once each, both due now.
 * @param projects The two projects.
 * @param comments The page both feeds read.
 * @param routes The routing.
 * @returns Once both were polled.
 */
async function pollBoth(
  projects: readonly ProjectId[],
  comments: readonly FeedComment[],
  routes: ReadonlyMap<string, Routing>,
): Promise<void> {
  for (const project of projects)
    await sql`UPDATE cursors SET due_at = now() - interval '1 second' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${project} AND feeds.archived_at IS NULL`.execute(
      database(),
    );
  const tick = { ...options(comments), routes };
  await pollFeed(database(), tick);
  await pollFeed(database(), tick);
}

describe('a request to take a card', () => {
  test("owes the card's assignee to Edgar once, across a replayed page and a fresh poller", async () => {
    const project = await oneFeed();
    const started = await poll(project, [request('a1', 'CARD-A')]);
    await poll(project, [request('a1', 'CARD-A')]);
    await poll(project, [request('a1', 'CARD-A')]);
    expect(started).toBe(0);
    expect(await owedFor('CARD-A')).toEqual([
      { extension: 'cards', slot: 'assignee', desired: 'self', version: 1, run_id: null },
    ]);
    expect((await startedFor(project)).runs).toEqual([]);
  });

  test("owes nothing for an outside author, whose request cannot make a card the team's", async () => {
    const project = await oneFeed();
    const outside = { id: 'stranger', email: 'x@example.com' };
    await poll(project, [request('a2', 'CARD-B', { author: outside })]);
    expect(await owedFor('CARD-B')).toEqual([]);
  });

  test('owes the assignee once on a mount several projects share', async () => {
    const { first, second, routes } = await sharedFeeds();
    await pollBoth([first, second], [request('a3', 'CARD-C')], routes);
    expect(await owedFor('CARD-C')).toMatchObject([{ slot: 'assignee', version: 1 }]);
  });
});

describe('a comment on a mount several projects share', () => {
  test('is read and stored once, and revises the run of the project that opened its pull request', async () => {
    const { first, second, routes } = await sharedFeeds();
    const parent = await readyRun(second);
    await pollBoth([first, second], [comment('s1')], routes);
    const stored = await database()
      .selectFrom('feed_items')
      .select('upstream_id')
      .where('upstream_id', '=', 'comment:s1')
      .execute();
    expect(stored).toHaveLength(1);
    expect((await startedFor(second)).runs).toMatchObject([
      { trigger_key: 'revise:s1', input: { runId: parent } },
    ]);
    expect((await startedFor(first)).runs).toEqual([]);
  });
});

describe('a mention on a mount several projects share', () => {
  test('starts one answer run, in the lead project', async () => {
    const { first, second, routes } = await sharedFeeds();
    const asked = comment('m1', {
      on: upstreamId.parse('CARD-D'),
      onUrl: 'https://tracker.example.com/CARD-D',
      body: untrusted('@edgar why this way?'),
      source: 'card',
    });
    await pollBoth([first, second], [asked], routes);
    expect((await startedFor(first)).runs.map((run) => run.trigger_key)).toEqual(['answer:m1']);
    expect((await startedFor(second)).runs).toEqual([]);
  });
});

describe('a comment on a card Edgar filed for a run', () => {
  /** The words the team writes on a filed card in these tests. */
  const said = 'Use the newer client instead.';

  /**
   * Builds a team member's comment on a filed card, written a minute from now, read while the card is assigned to Edgar.
   * @param card The filed card's id.
   * @param id The comment id.
   * @param overrides The fields that differ.
   * @returns The comment.
   */
  const filedOn = (card: string, id: string, overrides: Partial<FeedComment> = {}) =>
    comment(id, {
      on: upstreamId.parse(card),
      onUrl: `https://tracker.example.com/${card}`,
      body: untrusted(said),
      source: 'card',
      holder: { kind: 'edgar' },
      ...overrides,
    });

  /**
   * Names a person who holds a card, by their address.
   * @param email The person's address.
   * @returns The holder.
   */
  const personHolds = (email: string): Assignee => ({
    kind: 'person',
    person: { name: email, email },
  });

  /**
   * Owes a filed card's status on the mount cards with a hand-over, as a run of the card's end does.
   * @param card The filed card's id.
   * @param run The run that owes it.
   * @param assignee Who the card goes to, as an assignee write names them.
   * @returns Once owed.
   */
  const handed = (card: string, run: RunId, assignee: string) =>
    database()
      .insertInto('owed_writes')
      .values({
        extension: 'cards',
        target: card,
        slot: 'status',
        desired: jsonb(JSON.stringify({ stage: 'waiting', assignee })),
        run_id: run,
      })
      .execute();

  /**
   * Gives a time some seconds from now.
   * @param seconds The seconds.
   * @returns The time, in ISO 8601.
   */
  const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

  /** How a seeded run of an alert differs from a failed first run of alert ALERT-<card>, filed as <card> on the mount cards. */
  interface Filed {
    readonly status?: 'running' | 'succeeded' | 'failed' | 'cancelled';
    readonly ticket?: string;
    readonly key?: string;
    readonly workflow?: string;
    readonly author?: string;
    readonly input?: JsonValue;
    readonly feed?: string;
  }

  /**
   * Seeds a run of an alert whose card Edgar filed on the mount cards, kept by the feed cards so its trust is decided again by that feed's rules.
   * @param project The project.
   * @param card The filed card's id.
   * @param filed How the run differs from a failed first run.
   * @returns The run id.
   */
  async function filedRun(project: ProjectId, card: string, filed: Filed = {}): Promise<RunId> {
    const run = await seedRun(database(), project, filed.key);
    await placeRun(database(), run, filed.status ?? 'failed');
    const ticket = filed.ticket ?? `ALERT-${card}`;
    const author = { id: 'author-team', email: filed.author ?? 'team@example.com' };
    const settings = { mode: 'feeder_team', feed: filed.feed ?? 'cards', tracker: 'cards', card };
    await database()
      .updateTable('runs')
      .set({
        ticket,
        workflow: filed.workflow ?? 'test.flow',
        settings: jsonb({ ...settings, intake: { author } }),
        input: jsonb(
          filed.input ?? { trust: 'team', item: { upstreamId: ticket, comments: ['old'] } },
        ),
      })
      .where('id', '=', run)
      .execute();
    return run;
  }

  /**
   * Reads the runs a comment on a filed card started as the card's next run.
   * @param project The project.
   * @returns Their trigger keys, retried runs, settings and inputs.
   */
  async function reopened(project: ProjectId) {
    return database()
      .selectFrom('runs')
      .select(['trigger_key', 'retry_of', 'retry_from_stage', 'ticket', 'settings', 'input'])
      .where('project_id', '=', project)
      .where('trigger_key', 'like', 'retry:comment:%')
      .orderBy('trigger_key')
      .execute();
  }

  test('answers the open question of the run waiting on a person', async () => {
    const project = await oneFeed();
    const run = await filedRun(project, 'filed-q', { status: 'running' });
    const question = await seedStep(database(), {
      run_id: run,
      name: 'prepare',
      kind: 'wait',
      status: 'waiting',
    });
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    expect(await poll(project, [filedOn('filed-q', 'f1')])).toBe(0);
    const signals = await database()
      .selectFrom('signals')
      .select(['dedupe_key', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(signals).toMatchObject([
      { dedupe_key: `question:${question}`, payload: { commentId: 'f1', questionId: question } },
    ]);
  });

  /** What a run whose item named its card keeps in its settings. */
  const named = { named: true, filed: { key: 'ACME-12', url: 'https://b/1' } };

  /**
   * Marks a run's card as one its own item named, a person's card.
   * @param run The run.
   * @returns Once marked.
   */
  const mark = (run: RunId) =>
    sql`UPDATE runs SET settings = settings || ${jsonb(named)} WHERE id = ${run}`.execute(
      database(),
    );

  test("answers no open question from a comment on a card the run's own item named, which stays its owner's", async () => {
    const project = await oneFeed();
    const run = await filedRun(project, 'named-q', { status: 'running' });
    await mark(run);
    await seedStep(database(), { run_id: run, name: 'prepare', kind: 'wait', status: 'waiting' });
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    await poll(project, [filedOn('named-q', 'nq')]);
    const signals = await database()
      .selectFrom('signals')
      .select('dedupe_key')
      .where('run_id', '=', run)
      .execute();
    expect(signals).toEqual([]);
  });

  test("starts no run again from a reply on a card a failed run's own item named", async () => {
    const project = await oneFeed();
    await mark(await filedRun(project, 'named-f', { status: 'failed' }));
    expect(await poll(project, [filedOn('named-f', 'nf')])).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test("starts no revise run from a comment on a card a ready run's own item named", async () => {
    const project = await oneFeed();
    const ready = await readyRun(project, 'waiting', 'alerts:named-r');
    const filed = { tracker: 'cards', card: 'named-r', ...named };
    await sql`UPDATE runs SET settings = settings || ${jsonb(filed)} WHERE id = ${ready}`.execute(
      database(),
    );
    expect(await poll(project, [filedOn('named-r', 'nr')])).toBe(0);
  });

  test('starts one revise run of a ready run, writing to its filed card', async () => {
    const project = await oneFeed();
    const parent = await readyRun(project, 'waiting', 'alerts:filed-r');
    const filed = { tracker: 'cards', card: 'filed-r' };
    await sql`UPDATE runs SET settings = settings || ${jsonb(filed)} WHERE id = ${parent}`.execute(
      database(),
    );
    expect(await poll(project, [filedOn('filed-r', 'f2')])).toBe(1);
    const revise = await database()
      .selectFrom('runs')
      .select(['settings', 'input'])
      .where('project_id', '=', project)
      .where('trigger_key', '=', 'revise:f2')
      .execute();
    expect(revise).toMatchObject([{ settings: filed, input: { runId: parent } }]);
    expect(await reopened(project)).toEqual([]);
  });

  test.each(['failed', 'cancelled'] as const)(
    'starts the card once more from a %s run, with the comment as its instruction, once per comment',
    async (status) => {
      const project = await oneFeed();
      const ended = await filedRun(project, `filed-${status}`, { status });
      const once = filedOn(`filed-${status}`, `f3-${status}`);
      expect(await poll(project, [once])).toBe(1);
      expect(await poll(project, [once])).toBe(0);
      expect(await reopened(project)).toMatchObject([
        {
          trigger_key: `retry:comment:f3-${status}`,
          retry_of: ended,
          retry_from_stage: 0,
          ticket: `ALERT-filed-${status}`,
          settings: { mode: 'feeder_team', tracker: 'cards', card: `filed-${status}` },
          input: {
            trust: 'team',
            item: { upstreamId: `ALERT-filed-${status}`, comments: ['old'] },
            instruction: said,
            instructedAt: new Date(once.createdAt).toISOString(),
          },
        },
      ]);
    },
  );

  test.each([
    ['assigned to Edgar', { kind: 'edgar' }, undefined],
    [
      'held by the member a run of it handed it to',
      personHolds('Lead@example.com'),
      'person:lead@example.com',
    ],
    ['held by nobody, as a run of it left it', { kind: 'nobody' }, 'none'],
  ] satisfies [string, Assignee, string | undefined][])(
    'starts the card once more from a failed run while it is %s when the comment is read',
    async (_case, holder, assignee) => {
      const project = await oneFeed();
      const card = `held-${crypto.randomUUID()}`;
      const ended = await filedRun(project, card);
      if (assignee !== undefined) await handed(card, ended, assignee);
      expect(await poll(project, [filedOn(card, `h-${card}`, { holder })])).toBe(1);
      expect(await reopened(project)).toMatchObject([{ retry_of: ended }]);
    },
  );

  test.each([
    ['a person took it', personHolds('ana@example.com'), undefined],
    [
      'a person took it from the member a run of it handed it to',
      personHolds('ana@example.com'),
      'person:lead@example.com',
    ],
    [
      'a person took it after a run of it left it with nobody',
      personHolds('ana@example.com'),
      'none',
    ],
    [
      'nobody holds it, though a run of it handed it to a member',
      { kind: 'nobody' },
      'person:lead@example.com',
    ],
  ] satisfies [string, Assignee, string | undefined][])(
    'starts nothing from a comment on a filed card when %s',
    async (_case, holder, assignee) => {
      const project = await oneFeed();
      const card = `taken-${crypto.randomUUID()}`;
      const ended = await filedRun(project, card);
      if (assignee !== undefined) await handed(card, ended, assignee);
      expect(await poll(project, [filedOn(card, `t-${card}`, { holder })])).toBe(0);
      expect(await reopened(project)).toEqual([]);
    },
  );

  test('starts nothing from a comment whose feeder cannot tell who has the card, and never acts on it again', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-untold');
    const untold = comment('u1', {
      on: upstreamId.parse('filed-untold'),
      onUrl: 'https://tracker.example.com/filed-untold',
      body: untrusted(said),
      source: 'card',
    });
    expect(await poll(project, [untold])).toBe(0);
    expect(await poll(project, [filedOn('filed-untold', 'u1')])).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('keeps who had the card with a comment kept for a busy run, and starts the card once more by it once the run fails', async () => {
    const project = await oneFeed();
    const parents = [];
    for (const card of ['kept-edgar', 'kept-lead']) {
      const parent = await readyRun(project, 'running', `alerts:${card}`);
      const filed = {
        mode: 'feeder_team',
        feed: 'cards',
        tracker: 'cards',
        card,
        intake: { author: { id: 'author-team', email: 'team@example.com' } },
      };
      await database()
        .updateTable('runs')
        .set({
          ticket: `ALERT-${card}`,
          workflow: 'test.flow',
          settings: jsonb(filed),
          input: jsonb({ trust: 'team', item: { upstreamId: `ALERT-${card}` } }),
        })
        .where('id', '=', parent)
        .execute();
      parents.push(parent);
    }
    const [edgars, leads] = parents;
    if (edgars === undefined || leads === undefined) throw new Error('the runs were not seeded');
    await handed('kept-lead', leads, 'person:lead@example.com');
    await poll(project, [
      filedOn('kept-edgar', 'ke'),
      filedOn('kept-lead', 'kl', { holder: personHolds('lead@example.com') }),
    ]);
    expect([...(await heldOn(edgars)), ...(await heldOn(leads))]).toEqual(['ke', 'kl']);
    await moveTo(edgars, 'failed');
    await moveTo(leads, 'failed');
    expect(await settling()).toBe(2);
    expect((await reopened(project)).map((run) => run.trigger_key)).toEqual([
      'retry:comment:ke',
      'retry:comment:kl',
    ]);
  });

  test('starts the moved card once more from its declined run, in the project it moved to', async () => {
    const home = await oneFeed();
    const ended = await filedRun(home, 'filed-mv', { status: 'cancelled' });
    await database()
      .updateTable('runs')
      .set({ failure: jsonb({ code: 'error_flow_declined' }) })
      .where('id', '=', ended)
      .execute();
    const away = await movedOut(ended, home);
    expect(await poll(home, [filedOn('filed-mv', 'fmv', { createdAt: soon(60) })])).toBe(1);
    expect(await reopened(away)).toMatchObject([
      { trigger_key: 'retry:comment:fmv', retry_of: ended },
    ]);
  });

  test('starts nothing for a moved card whose failed run left an answer run still going in the project it came from', async () => {
    const home = await oneFeed();
    const ended = await filedRun(home, 'filed-bl');
    const away = await movedOut(ended, home);
    const answer = await seedRun(database(), home, 'answer:bl');
    await database()
      .updateTable('runs')
      .set({ ticket: 'filed-bl', settings: jsonb({ mode: 'feeder_team', feed: 'cards' }) })
      .where('id', '=', answer)
      .execute();
    await poll(home, [filedOn('filed-bl', 'fbl', { createdAt: soon(60) })]);
    expect(await reopened(away)).toEqual([]);
  });

  test('starts the card once more from a declined run, one run for the comments of one page, keyed on the newest', async () => {
    const project = await oneFeed();
    const ended = await filedRun(project, 'filed-d', { status: 'cancelled' });
    await database()
      .updateTable('runs')
      .set({ failure: jsonb({ code: 'error_flow_declined' }) })
      .where('id', '=', ended)
      .execute();
    const older = filedOn('filed-d', 'f4', { createdAt: soon(60) });
    const newer = filedOn('filed-d', 'f5', { body: untrusted('Pin it.'), createdAt: soon(120) });
    expect(await poll(project, [older, newer])).toBe(1);
    expect(await reopened(project)).toMatchObject([
      {
        trigger_key: 'retry:comment:f5',
        retry_of: ended,
        input: { instruction: `${said}\n\nPin it.` },
      },
    ]);
    const linked = await database()
      .selectFrom('feed_items')
      .select('run_id')
      .where('upstream_id', 'in', ['comment:f4', 'comment:f5'])
      .execute();
    expect(new Set(linked.map((row) => row.run_id)).size).toBe(1);
  });

  test("records the member who wrote the page's newest comment, case aside, as the new run's requester", async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-who', { status: 'failed' });
    const member = await signIn('team@example.com');
    const lead = await signIn('lead@example.com');
    const older = filedOn('filed-who', `w-${crypto.randomUUID()}`, {
      author: { id: 'author-lead', email: 'Lead@Example.com' },
      createdAt: soon(60),
    });
    const newer = filedOn('filed-who', `w-${crypto.randomUUID()}`, {
      author: { id: 'author-team', email: 'Team@Example.COM' },
      createdAt: soon(120),
    });
    expect(await poll(project, [newer, older])).toBe(1);
    await leave(member);
    await leave(lead);
    expect(await requesters(project, 'retry:comment:')).toEqual([
      { trigger_key: `retry:comment:${newer.commentId}`, requested_by: member },
    ]);
  });

  test('decides the trust of the new run again, so an item author who lost their grant starts an outside run', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-t', { author: 'gone@example.com' });
    expect(await poll(project, [filedOn('filed-t', 'f6')])).toBe(1);
    expect(await reopened(project)).toMatchObject([
      { settings: { mode: 'feeder_outside' }, input: { trust: 'outside' } },
    ]);
  });

  test('starts from the newest run of the card that started from its beginning, and reads an input nested in a stage', async () => {
    const project = await oneFeed();
    const nested = { input: { trust: 'team', item: { upstreamId: 'ALERT-filed-n' } } };
    const start = await filedRun(project, 'filed-n', { input: nested });
    const later = await filedRun(project, 'filed-n', { input: { stage: 3 } });
    await database()
      .updateTable('runs')
      .set({ retry_of: start, retry_from_stage: 3 })
      .where('id', '=', later)
      .execute();
    expect(await poll(project, [filedOn('filed-n', 'f7')])).toBe(1);
    expect(await reopened(project)).toMatchObject([
      {
        retry_of: start,
        input: { trust: 'team', item: { upstreamId: 'ALERT-filed-n' }, instruction: said },
      },
    ]);
  });

  test('starts no run for an outside author, Edgar, an old comment, a succeeded run, or a card no run filed', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-x');
    await filedRun(project, 'filed-s', { status: 'succeeded' });
    const comments = [
      filedOn('filed-x', 'n1', { author: { id: 'author-outside', email: 'x@example.org' } }),
      filedOn('filed-x', 'n2', { author: { id: 'bot', email: 'edgar@example.com' } }),
      filedOn('filed-x', 'n3', { createdAt: '2000-01-01T00:00:00.000Z' }),
      filedOn('filed-s', 'n4'),
      filedOn('filed-none', 'n5'),
    ];
    expect(await poll(project, comments)).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('starts no run while a run of the card or its item still moves: an older run, a revise run, an answer run, a later run of the item', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-o', { status: 'running' });
    await filedRun(project, 'filed-o');
    await filedRun(project, 'filed-v');
    await filedRun(project, 'filed-v', { status: 'running', workflow: reviseWorkflow });
    await filedRun(project, 'filed-a');
    await filedRun(project, 'other-card', { status: 'running', ticket: 'filed-a' });
    await filedRun(project, 'filed-c1');
    const recurrence = 'cards:ALERT-filed-c1:recurrence:1';
    await filedRun(project, 'filed-c2', {
      status: 'running',
      key: recurrence,
      ticket: 'ALERT-filed-c1',
    });
    const comments = ['filed-o', 'filed-v', 'filed-a', 'filed-c1'].map((card, n) =>
      filedOn(card, `o${n}`),
    );
    expect(await poll(project, comments)).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('starts no run when the newest run of the card is a comment run or of a workflow this worker does not run, and reads past a replay', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-g', { status: 'succeeded' });
    await filedRun(project, 'filed-g', { workflow: reviseWorkflow });
    await filedRun(project, 'filed-w', { workflow: 'gone.flow' });
    const real = await filedRun(project, 'filed-p', { status: 'succeeded' });
    const replay = await filedRun(project, 'filed-p');
    await markReplay(database(), replay, real);
    const filed = { feed: 'cards', tracker: 'cards', card: 'filed-p' };
    await sql`UPDATE runs SET settings = settings || ${jsonb(filed)} WHERE id = ${replay}`.execute(
      database(),
    );
    const comments = ['filed-g', 'filed-w', 'filed-p'].map((card, n) => filedOn(card, `g${n}`));
    expect(await poll(project, comments)).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('carries a long reply cut whole at the limit, never in the middle of a character', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-l');
    const body = untrusted(`${'x'.repeat(3999)}\u{1F600}tail`);
    expect(await poll(project, [filedOn('filed-l', 'l1', { body })])).toBe(1);
    expect(await reopened(project)).toMatchObject([{ input: { instruction: 'x'.repeat(3999) } }]);
  });

  test('drops the instruction of the run it retries when the reply holds no text', async () => {
    const project = await oneFeed();
    const input = {
      trust: 'team',
      item: { upstreamId: 'ALERT-filed-e' },
      instruction: 'Old words.',
    };
    await filedRun(project, 'filed-e', { input });
    expect(await poll(project, [filedOn('filed-e', 'e1', { body: untrusted('   ') })])).toBe(1);
    const [run] = await reopened(project);
    expect(keysOf(run?.input)).toEqual(['item', 'trust']);
  });

  test('starts no run once a later run of the same item succeeded, though the card it filed differs', async () => {
    const project = await oneFeed();
    await filedRun(project, 'filed-m1');
    const recurrence = 'cards:ALERT-filed-m1:recurrence:1';
    const later = { status: 'succeeded', key: recurrence, ticket: 'ALERT-filed-m1' } as const;
    await filedRun(project, 'filed-m2', later);
    expect(await poll(project, [filedOn('filed-m1', 'm1')])).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('still starts the card once more when the run of its item that succeeded came before it', async () => {
    const project = await oneFeed();
    const first = {
      status: 'succeeded',
      key: 'cards:ALERT-filed-k',
      ticket: 'ALERT-filed-k',
    } as const;
    await filedRun(project, 'filed-k0', first);
    const recurrence = { key: 'cards:ALERT-filed-k:recurrence:1', ticket: 'ALERT-filed-k' };
    const ended = await filedRun(project, 'filed-k1', recurrence);
    expect(await poll(project, [filedOn('filed-k1', 'k1')])).toBe(1);
    expect(await reopened(project)).toMatchObject([{ retry_of: ended }]);
  });

  test('starts no run when the feed that started the run is archived, even if its name is reused', async () => {
    const project = await oneFeed();
    const feeders = [
      { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker: 'none' },
      { mount: 'legacy', name: 'old', poll_seconds: 60, workflow: 'test.flow', tracker: 'cards' },
    ];
    for (const listed of [feeders, feeders.slice(0, 1)])
      await transaction(database(), async (open) =>
        ok(await syncFeeds(open, [{ projectId: project, feeders: listed }])),
      );
    await filedRun(project, 'filed-z', { feed: 'old' });
    expect(await poll(project, [filedOn('filed-z', 'z1')])).toBe(0);
    expect(await reopened(project)).toEqual([]);
  });

  test('starts the card once more for an instruction, and never for talk between people', async () => {
    const project = await oneFeed();
    const ended = await filedRun(project, 'filed-t');
    const asked = untrusted("@jf let's discuss this. Where is this coming from?");
    const talk = [
      filedOn('filed-t', 'k1', { body: asked, addressesOthers: true, createdAt: soon(60) }),
      filedOn('filed-t', 'k2', { thread: { startedByEdgar: false }, createdAt: soon(120) }),
    ];
    expect(await poll(project, talk)).toBe(0);
    expect(await reopened(project)).toEqual([]);
    const instruction = filedOn('filed-t', 'k3', { addressesOthers: false, createdAt: soon(180) });
    expect(await poll(project, [instruction])).toBe(1);
    expect(await reopened(project)).toMatchObject([
      { trigger_key: 'retry:comment:k3', retry_of: ended, input: { instruction: said } },
    ]);
  });

  test('starts the card once more in one project only on a mount several projects share', async () => {
    const { first, second, routes } = await sharedFeeds();
    const ended = await filedRun(second, 'filed-shared');
    await pollBoth([first, second], [filedOn('filed-shared', 'f8')], routes);
    expect(await reopened(second)).toMatchObject([
      { trigger_key: 'retry:comment:f8', retry_of: ended },
    ]);
    expect(await reopened(first)).toEqual([]);
  });

  describe("a person's edit to the card", () => {
    /** The text Edgar filed the card with, which the first read after filing keeps as its baseline. */
    const filedText = { title: 'Checkout fails', body: 'EDGAR is working on this item.' };

    /** The text a person gave the card after filing. */
    const editedText = { title: 'Checkout fails on Safari', body: 'Only on Safari 18.' };

    /** The item a seeded run of a filed card started from, with fields the card's text never replaces. */
    const stored = (card: string) => ({
      upstreamId: `ALERT-${card}`,
      title: 'Checkout fails',
      body: 'The log line.',
      labels: ['bug'],
      url: `https://logs.example.com/${card}`,
    });

    /**
     * Builds the card Edgar filed as its feeder reads it, written by Edgar's own account.
     * @param card The card's id.
     * @param seconds How many seconds from now the version was written.
     * @param text The card's title and body.
     * @returns The item.
     */
    const filedCard = (card: string, seconds: number, text = filedText): FeedItem => ({
      upstreamId: upstreamId.parse(card),
      version: soon(seconds),
      author: { id: 'u-edgar', email: 'edgar@example.com' },
      title: untrusted(text.title),
      body: untrusted(text.body),
      labels: [],
      url: `https://tracker.example.com/${card}`,
      state: 'open',
      assignedToEdgar: true,
    });

    /**
     * Records a card as filed by Edgar on the mount cards, as filing it does.
     * @param card The card's id.
     * @returns Once recorded.
     */
    const record = async (card: string) => {
      await database().insertInto('filed_cards').values({ tracker: 'cards', card }).execute();
    };

    /**
     * Seeds a run that filed a card, from an item with fields the card's text never replaces.
     * @param project The project.
     * @param card The card's id.
     * @param status How the run stands.
     * @returns The run id.
     */
    const cardRun = (project: ProjectId, card: string, status: Filed['status'] = 'failed') =>
      filedRun(project, card, { status, input: { trust: 'team', item: stored(card) } });

    /**
     * Reads the runs an edit to a filed card started.
     * @param project The project.
     * @returns Their trigger keys, retried runs, stages and inputs.
     */
    const edited = (project: ProjectId) =>
      database()
        .selectFrom('runs')
        .select(['id', 'trigger_key', 'retry_of', 'retry_from_stage', 'input'])
        .where('project_id', '=', project)
        .where('trigger_key', 'like', 'retry:edit:%')
        .orderBy('created_at')
        .execute();

    /**
     * Reads what a filed card's record kept of it.
     * @param card The card's id.
     * @returns The record's text columns.
     */
    const kept = (card: string) =>
      database()
        .selectFrom('filed_cards')
        .select(['title', 'body', 'upstream_version', 'baseline_title', 'baseline_body'])
        .where('card', '=', card)
        .executeTakeFirstOrThrow();

    test('keeps the newest title, body and version on the record, with the first read as its baseline, and stores no item and starts nothing', async () => {
      const project = await oneFeed();
      await record('edit-k');
      const first = filedCard('edit-k', 60);
      const later = filedCard('edit-k', 120, editedText);
      expect(await poll(project, [], workflows, [first])).toBe(0);
      expect(await kept('edit-k')).toEqual({
        ...filedText,
        upstream_version: first.version,
        baseline_title: filedText.title,
        baseline_body: filedText.body,
      });
      expect(await poll(project, [], workflows, [later])).toBe(0);
      expect(await kept('edit-k')).toEqual({
        ...editedText,
        upstream_version: later.version,
        baseline_title: filedText.title,
        baseline_body: filedText.body,
      });
      const items = await database()
        .selectFrom('feed_items')
        .select('id')
        .where('upstream_id', '=', 'edit-k')
        .execute();
      expect(items).toEqual([]);
    });

    for (const status of ['failed', 'cancelled'] as const)
      test(`starts one retry from the start after a ${status} run, its item taking the card's title and body and keeping every other field`, async () => {
        const project = await oneFeed();
        const card = `edit-${status}`;
        await record(card);
        const ended = await cardRun(project, card, status);
        expect(await poll(project, [], workflows, [filedCard(card, 60)])).toBe(0);
        const edit = filedCard(card, 120, editedText);
        expect(await poll(project, [], workflows, [edit])).toBe(1);
        expect(await edited(project)).toMatchObject([
          {
            trigger_key: `retry:edit:${card}:${edit.version}`,
            retry_of: ended,
            retry_from_stage: 0,
            input: { trust: 'team', item: { ...stored(card), ...editedText } },
          },
        ]);
      });

    test('starts nothing while a run of the card moves, and the next run takes the edited text', async () => {
      const project = await oneFeed();
      await record('edit-m');
      const running = await cardRun(project, 'edit-m', 'running');
      expect(await poll(project, [], workflows, [filedCard('edit-m', 60)])).toBe(0);
      expect(await poll(project, [], workflows, [filedCard('edit-m', 120, editedText)])).toBe(0);
      expect(await edited(project)).toEqual([]);
      await moveTo(running, 'failed');
      expect(await poll(project, [filedOn('edit-m', 'em1', { createdAt: soon(180) })])).toBe(1);
      expect(await reopened(project)).toMatchObject([
        {
          trigger_key: 'retry:comment:em1',
          retry_of: running,
          input: { item: { ...stored('edit-m'), ...editedText }, instruction: said },
        },
      ]);
    });

    test('starts nothing on a card a person took, and keeps its text for a later run', async () => {
      const project = await oneFeed();
      await record('edit-p');
      await cardRun(project, 'edit-p', 'failed');
      const held = {
        ...filedCard('edit-p', 120, editedText),
        assignedToEdgar: false,
        assigneeEmail: 'someone@example.com',
      };
      expect(await poll(project, [], workflows, [filedCard('edit-p', 60)])).toBe(0);
      expect(await poll(project, [], workflows, [held])).toBe(0);
      expect(await edited(project)).toEqual([]);
      expect(await kept('edit-p')).toMatchObject(editedText);
    });

    test('starts one retry when the person a failed run handed the card to edits it', async () => {
      const project = await oneFeed();
      await record('edit-h');
      const ended = await cardRun(project, 'edit-h', 'failed');
      await handed('edit-h', ended, 'person:lead@example.com');
      const withLead = { assignedToEdgar: false, assigneeEmail: 'Lead@example.com' };
      const first = { ...filedCard('edit-h', 60), ...withLead };
      const edit = { ...filedCard('edit-h', 120, editedText), ...withLead };
      expect(await poll(project, [], workflows, [first])).toBe(0);
      expect(await poll(project, [], workflows, [edit])).toBe(1);
      expect(await edited(project)).toMatchObject([{ retry_of: ended }]);
    });

    test('starts nothing after a run that succeeded', async () => {
      const project = await oneFeed();
      await record('edit-s');
      await cardRun(project, 'edit-s', 'succeeded');
      expect(await poll(project, [], workflows, [filedCard('edit-s', 60)])).toBe(0);
      expect(await poll(project, [], workflows, [filedCard('edit-s', 120, editedText)])).toBe(0);
      expect(await edited(project)).toEqual([]);
    });

    test('starts one run for an edited version read twice, and none for a later version of the same text once that run ended', async () => {
      const project = await oneFeed();
      await record('edit-t');
      await cardRun(project, 'edit-t');
      const edit = filedCard('edit-t', 120, editedText);
      expect(await poll(project, [], workflows, [filedCard('edit-t', 60)])).toBe(0);
      expect(await poll(project, [], workflows, [edit])).toBe(1);
      expect(await poll(project, [], workflows, [edit])).toBe(0);
      const [first] = await edited(project);
      if (first === undefined) throw new Error('the edit started no run');
      await placeRun(database(), runId.parse(first.id), 'running');
      await moveTo(runId.parse(first.id), 'failed');
      expect(await poll(project, [], workflows, [filedCard('edit-t', 180, editedText)])).toBe(0);
      expect((await edited(project)).map((run) => run.trigger_key)).toEqual([
        `retry:edit:edit-t:${edit.version}`,
      ]);
    });
  });
});

describe('talk between people on a card Edgar holds', () => {
  /** A person asking another person, mentioning them. */
  const asking = untrusted("@jf let's discuss this. Where is this coming from?");

  /** Background a person gives in reply to another person's question. */
  const background = untrusted(
    'This comes from the sql audit I did for if we should switch sql major version',
  );

  /** A person in another person's thread who asks Edgar for a change. */
  const askingEdgar = untrusted('@edgar use a 5min timeout instead');

  /** A person's own thread, its first comment not Edgar's. */
  const personThread = { startedByEdgar: false } as const;

  /**
   * Reads the revise runs a project's comments started.
   * @param project The project.
   * @returns Their trigger keys.
   */
  async function revisions(project: ProjectId): Promise<string[]> {
    const { runs } = await startedFor(project);
    return runs.filter((run) => run.workflow === reviseWorkflow).map((run) => run.trigger_key);
  }

  test('starts no revise run for a reply in a thread a person started, or a comment that mentions another person', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const talk = [
      comment('t1', { body: asking, addressesOthers: true }),
      comment('t2', { body: background, thread: personThread, addressesOthers: false }),
    ];
    expect(await poll(project, talk)).toBe(0);
    expect(await revisions(project)).toEqual([]);
  });

  test('still starts exactly one revise run for a top-level instruction that mentions nobody', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const instruction = untrusted('Use a 5min timeout instead');
    const talk = comment('t3', { body: background, thread: personThread });
    const said = comment('t4', { body: instruction, addressesOthers: false });
    expect(await poll(project, [talk, said])).toBe(1);
    expect(await revisions(project)).toEqual(['revise:t4']);
  });

  test("still revises for a reply in Edgar's own thread, and for a mention of Edgar in a person's thread", async () => {
    const project = await oneFeed();
    await readyRun(project);
    const edgarThread = { startedByEdgar: true } as const;
    expect(await poll(project, [comment('t5', { body: background, thread: edgarThread })])).toBe(1);
    await revisionsDone(project);
    const mention = { body: askingEdgar, thread: personThread, addressesOthers: true };
    expect(await poll(project, [comment('t6', mention)])).toBe(1);
    expect(await revisions(project)).toEqual(['revise:t5', 'revise:t6']);
  });

  test('still revises for a follow-up in a thread a person started by asking Edgar, which Edgar replied in', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const asked = { startedByEdgar: false, firstComment: untrusted('@edgar do X') };
    const followUp = comment('t9', { body: untrusted('also Y'), thread: asked });
    expect(await poll(project, [followUp])).toBe(1);
    expect(await revisions(project)).toEqual(['revise:t9']);
  });

  test('keeps acting as before when the feeder cannot tell the thread or the mentions', async () => {
    const project = await oneFeed();
    await readyRun(project);
    expect(await poll(project, [comment('t7', { body: asking })])).toBe(1);
    expect(await revisions(project)).toEqual(['revise:t7']);
  });

  test("still answers the open question of a run with a reply in Edgar's own thread", async () => {
    const project = await oneFeed();
    const run = await seedRun(database(), project, 'cards:CARD-1');
    const question = await seedStep(database(), {
      run_id: run,
      name: 'prepare',
      kind: 'wait',
      status: 'waiting',
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', ticket: 'CARD-1', waiting_on: 'person', wait_signal: 'review' })
      .where('id', '=', run)
      .execute();
    const reply = {
      on: upstreamId.parse('CARD-1'),
      source: 'card',
      thread: { startedByEdgar: true },
      addressesOthers: true,
    } as const;
    expect(await poll(project, [comment('t8', reply)])).toBe(0);
    const signals = await database()
      .selectFrom('signals')
      .select('dedupe_key')
      .where('run_id', '=', run)
      .execute();
    expect(signals).toEqual([{ dedupe_key: `question:${question}` }]);
  });
});

describe('the person a comment run records as its requester', () => {
  test('a revise run records the current member whose sign-in address the comment author has, case aside, and nobody without one', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const ids = [1, 2, 3].map((index) => `who-${index}-${crypto.randomUUID()}`);
    const [before, signed, after] = ids.map((id) =>
      comment(id, { author: { id: 'author-team', email: 'Team@Example.com' } }),
    );
    if (before === undefined || signed === undefined || after === undefined)
      throw new Error('three comments');
    expect(await poll(project, [before])).toBe(1);
    await revisionsDone(project);
    const member = await signIn('team@example.com');
    expect(await poll(project, [signed])).toBe(1);
    await revisionsDone(project);
    await leave(member);
    expect(await poll(project, [after])).toBe(1);
    expect(await requesters(project, 'revise:')).toEqual([
      { trigger_key: `revise:${before.commentId}`, requested_by: null },
      { trigger_key: `revise:${signed.commentId}`, requested_by: member },
      { trigger_key: `revise:${after.commentId}`, requested_by: null },
    ]);
  });

  test('an answer run records the team member a mention came from, and nobody for a member off the team or a stranger', async () => {
    const project = await oneFeed();
    const member = await signIn('team@example.com');
    const viewer = await signIn('viewer@example.com');
    const card = upstreamId.parse(`CARD-${crypto.randomUUID()}`);
    const asks = untrusted('@edgar why is this slow?');
    const from = (id: string, email: string) =>
      comment(`ask-${crypto.randomUUID()}`, { on: card, author: { id, email }, body: asks });
    const known = from('author-team', 'TEAM@example.com');
    const watching = from('author-viewer', 'viewer@example.com');
    const stranger = from('author-stranger', `stranger-${crypto.randomUUID()}@example.org`);
    expect(await poll(project, [known, watching, stranger])).toBe(3);
    await leave(member);
    await leave(viewer);
    const byKey = (left: { trigger_key: string }, right: { trigger_key: string }) =>
      left.trigger_key.localeCompare(right.trigger_key);
    expect((await requesters(project, 'answer:')).toSorted(byKey)).toEqual(
      [
        { trigger_key: `answer:${known.commentId}`, requested_by: member },
        { trigger_key: `answer:${watching.commentId}`, requested_by: null },
        { trigger_key: `answer:${stranger.commentId}`, requested_by: null },
      ].toSorted(byKey),
    );
  });

  test('a revise run from a GitHub author with no address records the member whose grant names their id', async () => {
    const project = await oneFeed();
    await readyRun(project);
    const member = await signIn('octo@example.com');
    const review = comment(`gh-${crypto.randomUUID()}`, {
      author: { id: '4242', email: undefined },
    });
    expect(await poll(project, [review], workflows, [], 'github')).toBe(1);
    await leave(member);
    expect(await requesters(project, 'revise:')).toEqual([
      { trigger_key: `revise:${review.commentId}`, requested_by: member },
    ]);
  });
});
