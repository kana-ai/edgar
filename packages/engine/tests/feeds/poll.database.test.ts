import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  cardIdOf,
  err,
  feedPosition,
  fence,
  isBackground,
  microUsd,
  ok,
  runId,
  untrusted,
  upstreamId,
  type FeedItem,
  type Feeder,
  type Forge,
  type Releases,
  type RunId,
  type PollPage,
  type ProjectId,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { jsonb, transaction, type JsonValue } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { z } from 'zod';
import { cardNamesOf, type CardNames } from '../../src/delivery/public';
import { commitChecksOf } from '../../src/feeds/commits';
import { pollFeed } from '../../src/feeds/poll';
import { fileOpenRuns } from '../../src/feeds/start';
import { watchedCards } from '../../src/feeds/taken';
import { filedCard } from '../../src/feeds/family';
import { readersOf } from '../../src/feeds/naming';
import type { PollOptions } from '../../src/feeds/types';
import type { FixChecks } from '../../src/feeds/recurrence';
import type { Routing } from '../../src/feeds/routes';
import { syncFeeds, type FeederEntry } from '../../src/feeds/sync';
import { cardClosedSignal } from '../../src/store/signals';
import { placeRun, release, seedProject, seedRun, seedStep, testWorkflow } from '../seed';

const fresh: { current?: FreshDatabase } = {};

const nul = String.fromCodePoint(0);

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
 * Builds a feed item.
 * @param id The upstream id.
 * @param overrides The fields that differ from a team card.
 * @returns The item.
 */
function card(id: string, overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    upstreamId: upstreamId.parse(id),
    version: '2099-01-01T00:00:00.000Z',
    author: { id: 'author-team', email: 'team@example.com' },
    title: untrusted(`Card ${id}`),
    body: untrusted('Please fix it.'),
    labels: ['bug'],
    url: `https://tracker.example.com/${id}`,
    state: 'open',
    ...overrides,
  };
}

/**
 * Builds a page.
 * @param items The items.
 * @param next Where the next poll resumes.
 * @param complete Whether the feeder is caught up.
 * @returns The page.
 */
function page(items: readonly FeedItem[], next: string, complete: boolean = true): PollPage {
  return { items, next: feedPosition.parse(next), complete };
}

/**
 * A feeder that answers each call with the next answer, repeating the last.
 * @param answers The answers in order.
 * @returns The feeder and the positions it was asked for.
 */
function feeder(answers: readonly Result<PollPage, ProviderError>[]): {
  readonly feeder: Feeder;
  readonly asked: (string | null)[];
} {
  const asked: (string | null)[] = [];
  return {
    asked,
    feeder: {
      poll: async (position) => {
        asked.push(position);
        const answer = answers[Math.min(asked.length - 1, answers.length - 1)];
        if (answer === undefined) throw new Error('the fake feeder has no answer');
        return answer;
      },
    },
  };
}

const rateLimited: ProviderError = {
  code: 'error_tracker_rate_limited',
  kind: 'rate_limited',
  message: 'The tracker asked to slow down.',
  fix: 'Wait for the limit to reset.',
  retry: 'temporary',
  progress: 'refused',
  provider: 'tracker',
  operation: 'poll',
  vendorCode: 'RATELIMITED',
  target: undefined,
  cause: undefined,
};

const unavailable: ProviderError = {
  ...rateLimited,
  code: 'error_tracker_unavailable',
  kind: 'unavailable',
  message: 'The tracker did not answer.',
  progress: 'sent_without_answer',
  vendorCode: undefined,
};

const refused: ProviderError = {
  ...unavailable,
  code: 'error_tracker_unauthenticated',
  kind: 'unauthenticated',
  message: 'The tracker refused the key.',
  retry: 'permanent',
  progress: 'refused',
};

/**
 * The options of one tick over one fake feeder.
 * @param source The feeder.
 * @param maxPages The page bound.
 * @returns The options.
 */
function options(source: Feeder, maxPages: number = 5): PollOptions {
  return {
    feeders: new Map([['cards', { feeder: source, kind: 'cards' }]]),
    workflows: [testWorkflow()],
    access: {
      grants: [{ email: 'team@example.com', role: 'operator' }],
      bots: ['edgar@example.com'],
    },
    release,
    budget: microUsd.parse(1_000_000),
    deadlineSeconds: 3600,
    timeoutSeconds: 5,
    maxPages,
    signal: new AbortController().signal,
    kinds: new Map([
      ['cards', 'cards'],
      ['board', 'board'],
    ]),
  };
}

/**
 * Creates one project with one feed; the sync archives the feeds of earlier tests, so only this one can be claimed.
 * @param overrides The feeder settings that differ from a plain feeder.
 * @returns The project id.
 */
async function oneFeed(overrides: Partial<FeederEntry> = {}): Promise<ProjectId> {
  const project = await seedProject(database());
  const feeders = [
    {
      mount: 'cards',
      name: 'cards',
      poll_seconds: 60,
      workflow: 'test.flow',
      tracker: 'none',
      ...overrides,
    },
  ];
  const synced = await transaction(database(), async (open) =>
    ok(await syncFeeds(open, [{ projectId: project, feeders }])),
  );
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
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
 * Reads what a project's feed stored: its cursor, its items, and the runs it started.
 * @param project The project.
 * @returns The cursor, the item ids with their trust, and the runs' trigger keys and settings.
 */
async function storedFor(project: ProjectId) {
  const cursor = await database()
    .selectFrom('cursors')
    .innerJoin('feeds', 'feeds.id', 'cursors.feed_id')
    .select([
      'cursors.position',
      'cursors.version',
      'cursors.failures',
      'cursors.last_failure',
      'cursors.due_at',
    ])
    .where('feeds.project_id', '=', project)
    .where('feeds.archived_at', 'is', null)
    .executeTakeFirstOrThrow();
  const items = await database()
    .selectFrom('feed_items')
    .innerJoin('feeds', 'feeds.id', 'feed_items.feed_id')
    .select([
      'feed_items.upstream_id',
      'feed_items.upstream_version',
      'feed_items.trust',
      'feed_items.run_id',
      'feed_items.body',
    ])
    .where('feeds.project_id', '=', project)
    .orderBy('feed_items.upstream_id')
    .orderBy('feed_items.upstream_version')
    .execute();
  const runs = await database()
    .selectFrom('runs')
    .select(['id', 'trigger_key', 'settings', 'input', 'title'])
    .where('project_id', '=', project)
    .orderBy('trigger_key')
    .execute();
  return { cursor, items, runs };
}

describe('pollFeed', () => {
  test('stores a page, starts a run per new item and moves the cursor, all in one commit', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(
        page(
          [
            card('c-1', { key: 'ENG-1' }),
            card('c-2', { author: { id: 'stranger', email: 'x@example.com' } }),
          ],
          'p-1',
        ),
      ),
    ]);
    const tally = await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 2, started: 2, outcome: 'caught_up' }),
    );
    expect(source.asked).toEqual([null]);
    expect(stored.cursor).toMatchObject({ position: 'p-1', version: 2, failures: 0 });
    expect(stored.runs.map((run) => [run.trigger_key, run.settings, run.title])).toEqual([
      [
        'cards:c-1',
        {
          mode: 'feeder_team',
          feed: 'cards',
          tracker: 'none',
          intake: { author: { id: 'author-team', email: 'team@example.com' } },
        },
        'Card c-1',
      ],
      [
        'cards:c-2',
        {
          mode: 'feeder_outside',
          feed: 'cards',
          tracker: 'none',
          intake: { author: { id: 'stranger', email: 'x@example.com' } },
        },
        'Card c-2',
      ],
    ]);
    expect(stored.runs[0]?.input).toMatchObject({
      trust: 'team',
      item: { upstreamId: 'c-1', key: 'ENG-1', body: 'Please fix it.' },
    });
    expect(stored.runs[1]?.input).not.toHaveProperty('item.key');
    expect(stored.items.map((item) => [item.upstream_id, item.trust, item.run_id])).toEqual(
      stored.runs.map((run, index) => [`c-${index + 1}`, index === 0 ? 'team' : 'outside', run.id]),
    );
  });

  test('starts a team run only for the authors a feeder counts as the team by the start of their id', async () => {
    const project = await oneFeed({ team_authors: ['user:'] });
    const source = feeder([
      ok(
        page(
          [
            card('c-1', { author: { id: 'user:17', email: undefined } }),
            card('c-2', { author: { id: 'visitor:17', email: undefined } }),
          ],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    expect(stored.runs.map((run) => [run.trigger_key, run.settings, run.input])).toMatchObject([
      ['cards:c-1', { mode: 'feeder_team' }, { trust: 'team' }],
      ['cards:c-2', { mode: 'feeder_outside' }, { trust: 'outside' }],
    ]);
  });

  test("names a machine-written finding's source by its feeder's label, when it sets one, instead of the mount", async () => {
    const project = await oneFeed({ trust: 'team', label: 'prod-error' });
    const finding = card('f-1', {
      author: { id: 'finding:logs-1', email: undefined },
      title: untrusted('The export fails'),
    });
    const source = feeder([ok(page([finding], 'p-1'))]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    expect(stored.runs.map((run) => run.settings)).toEqual([
      {
        mode: 'feeder_team',
        feed: 'cards',
        tracker: 'none',
        source: 'prod-error',
        intake: { author: { id: 'finding:logs-1' } },
      },
    ]);
  });

  test("files every item, a person's as much as a machine-written finding, as a card on a tracker of another mount, once, and keeps the card's id on its run", async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const finding = card('f-1', {
      author: { id: 'finding:aikido-1', email: undefined },
      title: untrusted('Old lodash'),
    });
    const source = feeder([ok(page([finding, card('c-2')], 'p-1'))]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    const id = cardIdOf(`${project}:cards:f-1`);
    const runs = stored.runs.toSorted((left, right) =>
      right.trigger_key.localeCompare(left.trigger_key),
    );
    expect(runs.map((run) => [run.trigger_key, run.settings])).toEqual([
      [
        'cards:f-1',
        {
          mode: 'feeder_team',
          feed: 'cards',
          tracker: 'board',
          card: id,
          source: 'cards',
          intake: { author: { id: 'finding:aikido-1' } },
        },
      ],
      [
        'cards:c-2',
        {
          mode: 'feeder_team',
          feed: 'cards',
          tracker: 'board',
          card: cardIdOf(`${project}:cards:c-2`),
          intake: { author: { id: 'author-team', email: 'team@example.com' } },
        },
      ],
    ]);
    const filed = await database()
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'desired', 'run_id'])
      .where('slot', '=', 'file')
      .where(
        'run_id',
        'in',
        stored.runs.map((run) => run.id),
      )
      .execute();
    expect(
      filed
        .map((row) => [row.extension, row.target, row.run_id])
        .toSorted((left, right) => String(left[1]).localeCompare(String(right[1]))),
    ).toEqual(
      [
        ['board', id, runs[0]?.id ?? null],
        ['board', cardIdOf(`${project}:cards:c-2`), runs[1]?.id ?? null],
      ].toSorted((left, right) => String(left[1]).localeCompare(String(right[1]))),
    );
    const desired = z
      .object({ key: z.string(), title: z.string(), body: z.string() })
      .parse(JSON.parse(z.string().parse(filed.find((row) => row.target === id)?.desired)));
    expect(desired).toMatchObject({ key: `${project}:cards:f-1`, title: 'Old lodash' });
    expect(desired.body).toBe(
      'EDGAR is working on this item from cards: https://tracker.example.com/f-1\n\nPlease fix it.',
    );
  });

  test("files a card for each open run an item started before its feed named a tracker, once, whatever the feed's name, and none for an ended run, a replay or a comment's run", async () => {
    const project = await oneFeed({ trust: 'team' });
    const fenced = untrusted(
      `Please fix it.\n${fence(untrusted('at export (export.ts:12)'), 'logs')}`,
    );
    const source = feeder([
      ok(page([card('c-1', { body: fenced }), card('c-2'), card('c-3'), card('c-4')], 'p-1')),
    ]);
    await pollFeed(database(), options(source.feeder));
    const started = await storedFor(project);
    const byKey = new Map(started.runs.map((run) => [run.trigger_key, run.id]));
    await sql`UPDATE runs SET status = 'cancelled', finished_at = now() WHERE id = ${byKey.get('cards:c-2') ?? ''}`.execute(
      database(),
    );
    await sql`UPDATE runs SET settings = settings || ${jsonb({ replay: 'run-0' })} WHERE id = ${byKey.get('cards:c-3') ?? ''}`.execute(
      database(),
    );
    await sql`UPDATE runs SET trigger_key = 'answer:c-4' WHERE id = ${byKey.get('cards:c-4') ?? ''}`.execute(
      database(),
    );
    await sql`UPDATE runs SET settings = settings || ${jsonb({ feed: 'issues' })} WHERE project_id = ${project}`.execute(
      database(),
    );
    await sql`UPDATE feeds SET name = 'issues', settings = settings || ${jsonb({ tracker: 'board' })} WHERE project_id = ${project}`.execute(
      database(),
    );
    const kinds = options(source.feeder).kinds;
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds)).toEqual(ok(1));
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds)).toEqual(ok(0));
    const id = cardIdOf(`${project}:cards:c-1`);
    const stored = await storedFor(project);
    expect(stored.runs.find((run) => run.trigger_key === 'cards:c-1')?.settings).toMatchObject({
      tracker: 'board',
      card: id,
    });
    expect(stored.runs.find((run) => run.trigger_key === 'cards:c-2')?.settings).not.toHaveProperty(
      'card',
    );
    expect(stored.runs.find((run) => run.trigger_key === 'cards:c-3')?.settings).not.toHaveProperty(
      'card',
    );
    expect(
      stored.runs.find((run) => run.trigger_key === 'answer:c-4')?.settings,
    ).not.toHaveProperty('card');
    const owed = await database()
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'run_id', 'desired'])
      .where('slot', '=', 'file')
      .where(
        'run_id',
        'in',
        stored.runs.map((run) => run.id),
      )
      .execute();
    expect(owed).toMatchObject([
      { extension: 'board', target: id, run_id: byKey.get('cards:c-1') ?? null },
    ]);
    expect(JSON.parse(z.string().parse(owed[0]?.desired))).toMatchObject({
      body: 'EDGAR is working on this item from cards: https://tracker.example.com/c-1\n\nPlease fix it.\nat export (export.ts:12)',
    });
  });

  test("carries an item's comments and links into its run, cleaned and bounded, and none for an item with neither", async () => {
    const project = await oneFeed();
    const comments = [untrusted('Newest\u{0} note.'), untrusted('x'.repeat(9000))];
    const source = feeder([
      ok(
        page(
          [card('c-1', { comments, links: ['https://example.com/pull/9'] }), card('c-2')],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    const carried = z
      .object({
        item: z.object({ comments: z.array(z.string()).optional(), links: z.unknown() }),
      })
      .parse(stored.runs[0]?.input);
    expect(carried.item.comments?.map((text) => text.length)).toEqual([12, 8192]);
    expect(carried.item.comments?.[0]).toBe('Newest note.');
    expect(carried.item.links).toEqual(['https://example.com/pull/9']);
    expect(stored.runs[1]?.input).not.toHaveProperty('item.comments');
    expect(stored.runs[1]?.input).not.toHaveProperty('item.links');
  });

  test('starts the run of an item with the priority its feeder read, and normal for an item without one', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(
        page(
          [card('c-1', { priority: 'urgent' }), card('c-2'), card('c-3', { priority: 'low' })],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const runs = await database()
      .selectFrom('runs')
      .select(['ticket', 'priority'])
      .where('project_id', '=', project)
      .orderBy('ticket')
      .execute();
    expect(runs).toEqual([
      { ticket: 'c-1', priority: 0 },
      { ticket: 'c-2', priority: 2 },
      { ticket: 'c-3', priority: 3 },
    ]);
  });

  test('carries whose request an item is into its run, cleaned, and nobody for an item without a name left', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(
        page(
          [
            card('c-1', { requestedBy: { name: 'Ada\u{0} Lovelace', email: 'ada@example.com' } }),
            card('c-2', { requestedBy: { name: '\u{0}', email: undefined } }),
            card('c-3'),
          ],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    expect(stored.runs[0]?.input).toMatchObject({
      item: { requestedBy: { name: 'Ada Lovelace', email: 'ada@example.com' } },
    });
    expect(stored.runs[1]?.input).not.toHaveProperty('item.requestedBy');
    expect(stored.runs[2]?.input).not.toHaveProperty('item.requestedBy');
  });

  test('carries the person an item belongs to into its run, cleaned, and nobody for an item without a name left', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(
        page(
          [
            card('c-1', { owner: { name: 'Ana\u{0} Ruiz', role: 'assignee' } }),
            card('c-2', { owner: { name: '\u{0}', role: 'creator' } }),
          ],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const stored = await storedFor(project);
    expect(stored.runs[0]?.input).toMatchObject({
      item: { owner: { name: 'Ana Ruiz', role: 'assignee' } },
    });
    expect(stored.runs[1]?.input).not.toHaveProperty('item.owner');
  });

  test("starts a run on the requester's behalf when they wrote the card and are a member, and on nobody's otherwise", async () => {
    const project = await oneFeed();
    await database()
      .insertInto('members')
      .values({ identity: 'team-identity', email: 'team@example.com', display_name: 'Team' })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    const member = await database()
      .selectFrom('members')
      .select('id')
      .where('email', '=', 'team@example.com')
      .executeTakeFirstOrThrow();
    const source = feeder([
      ok(
        page(
          [
            card('c-1', { requestedBy: { name: 'Team', email: 'team@example.com' } }),
            card('c-2', { requestedBy: { name: 'Ada', email: 'ada@example.com' } }),
          ],
          'p-1',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    const runs = await database()
      .selectFrom('runs')
      .select(['ticket', 'requested_by'])
      .where('project_id', '=', project)
      .orderBy('ticket')
      .execute();
    expect(runs).toEqual([
      { ticket: 'c-1', requested_by: member.id },
      { ticket: 'c-2', requested_by: null },
    ]);
  });

  test('creates nothing new from a replayed page, and links a new version to the run it already started', async () => {
    const project = await oneFeed();
    const first = page([card('c-1')], 'p-1');
    const replayed = page(
      [card('c-1'), card('c-1', { version: '2099-01-02T00:00:00.000Z' })],
      'p-1',
    );
    await pollFeed(database(), options(feeder([ok(first)]).feeder));
    await due(project);
    const again = await pollFeed(database(), options(feeder([ok(replayed)]).feeder));
    const stored = await storedFor(project);
    expect(again).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 1, started: 0, outcome: 'caught_up' }),
    );
    expect(stored.runs.map((run) => run.trigger_key)).toEqual(['cards:c-1']);
    expect(stored.items.map((item) => [item.upstream_version, item.run_id])).toEqual([
      ['2099-01-01T00:00:00.000Z', stored.runs[0]?.id ?? null],
      ['2099-01-02T00:00:00.000Z', stored.runs[0]?.id ?? null],
    ]);
  });

  test('drops Edgar own items and items that carry its marker, and clips a long body to its byte limit', async () => {
    const project = await oneFeed();
    const items = [
      card('c-1', { author: { id: 'bot', email: 'edgar@example.com' } }),
      card('c-2', { body: untrusted('Answered.\n<!-- edgar:op=abc -->') }),
      card('c-3', { body: untrusted('é'.repeat(40_000)) }),
    ];
    const tally = await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(tally).toMatchObject({ ok: true, value: { stored: 1, started: 1 } });
    expect(stored.items.map((item) => [item.upstream_id, Buffer.byteLength(item.body)])).toEqual([
      ['c-3', 65_536],
    ]);
  });

  test('skips a card Edgar filed by its record alone, filed through another mount, keeping what each says on its record, while it starts an incident card a person handed to Edgar and a card a person asked for in chat', async () => {
    const project = await oneFeed();
    await database()
      .insertInto('filed_cards')
      .values([
        { tracker: 'board', card: 'f-mirror' },
        { tracker: 'board', card: 'f-held', source: 'logs', fingerprint: '0123456789abcdef' },
        { tracker: 'board', card: 'f-handed', source: 'logs', fingerprint: 'fedcba9876543210' },
      ])
      .execute();
    const edgar = { author: { id: 'u-edgar', email: undefined }, assignedToEdgar: true };
    const asker = { name: 'Team', email: 'team@example.com' };
    const items = [
      card('f-mirror', { ...edgar, body: untrusted('EDGAR is working on this item.') }),
      card('f-held', { ...edgar, body: untrusted('Seen 3 times.') }),
      card('f-handed', { ...edgar, body: untrusted('Seen 3 times.'), requestedBy: asker }),
      card('f-asked', { ...edgar, body: untrusted('Fix the login page.') }),
    ];
    const tally = await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(tally).toMatchObject({ ok: true, value: { stored: 2, started: 2 } });
    expect(stored.items.map((item) => [item.upstream_id, item.trust])).toEqual([
      ['f-asked', 'team'],
      ['f-handed', 'team'],
    ]);
    expect(stored.runs.map((run) => run.trigger_key)).toEqual(['cards:f-asked', 'cards:f-handed']);
    const kept = await database()
      .selectFrom('filed_cards')
      .select(['card', 'body', 'baseline_body'])
      .where('card', 'in', ['f-mirror', 'f-held', 'f-handed'])
      .orderBy('card')
      .execute();
    expect(kept).toEqual([
      { card: 'f-handed', body: 'Seen 3 times.', baseline_body: 'Seen 3 times.' },
      { card: 'f-held', body: 'Seen 3 times.', baseline_body: 'Seen 3 times.' },
      {
        card: 'f-mirror',
        body: 'EDGAR is working on this item.',
        baseline_body: 'EDGAR is working on this item.',
      },
    ]);
  });

  test('records a provider failure and backs off without moving the cursor', async () => {
    const project = await oneFeed();
    const tally = await pollFeed(database(), options(feeder([err(unavailable)]).feeder));
    const stored = await storedFor(project);
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 0, stored: 0, started: 0, outcome: 'failed' }),
    );
    expect(stored.cursor).toMatchObject({
      position: null,
      version: 1,
      failures: 1,
      last_failure: {
        code: 'error_tracker_unavailable',
        kind: 'unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
    const stamped = z.object({ at: z.iso.datetime({ offset: true }) });
    expect(stamped.safeParse(stored.cursor.last_failure).success).toBe(true);
    expect(stored.cursor.due_at.getTime()).toBeGreaterThan(Date.now() + 100_000);
    expect(stored.runs).toEqual([]);
  });

  test('queues one unhealthy notice for the admins on the third failure in a row a person must fix, naming the code only, and none on the fourth', async () => {
    const project = await oneFeed();
    for (let polls = 0; polls < 4; polls += 1) {
      await due(project);
      await pollFeed(database(), options(feeder([err(refused)]).feeder));
    }
    const feed = await database()
      .selectFrom('feeds')
      .innerJoin('cursors', 'cursors.feed_id', 'feeds.id')
      .innerJoin('projects', 'projects.id', 'feeds.project_id')
      .select(['feeds.id', 'cursors.advanced_at', 'projects.slug'])
      .where('feeds.project_id', '=', project)
      .where('feeds.archived_at', 'is', null)
      .executeTakeFirstOrThrow();
    const notices = await database()
      .selectFrom('outbox')
      .select(['dedupe_key', 'run_id', 'payload'])
      .where('dedupe_key', 'like', `health:unhealthy:${feed.id}:%`)
      .execute();
    const stored = await storedFor(project);
    expect(notices).toEqual([
      {
        dedupe_key: `health:unhealthy:${feed.id}:${feed.advanced_at.toISOString()}`,
        run_id: null,
        payload: {
          kind: 'health',
          state: 'unhealthy',
          summary: `The cards feed cards of project ${feed.slug} failed 3 polls in a row. The last failure was error_tracker_unauthenticated.`,
        },
      },
    ]);
    expect(JSON.stringify(notices)).not.toContain(refused.message);
    expect(stored.cursor).toMatchObject({ position: null, version: 1, failures: 4 });
    expect(stored.runs).toEqual([]);
  });

  test('queues no notice for three failures in a row that may pass on their own, a self-healing outage', async () => {
    const project = await oneFeed();
    for (let polls = 0; polls < 4; polls += 1) {
      await due(project);
      await pollFeed(database(), options(feeder([err(unavailable)]).feeder));
    }
    const feed = await database()
      .selectFrom('feeds')
      .select('id')
      .where('project_id', '=', project)
      .where('archived_at', 'is', null)
      .executeTakeFirstOrThrow();
    const notices = await database()
      .selectFrom('outbox')
      .select('dedupe_key')
      .where('dedupe_key', 'like', `health:unhealthy:${feed.id}:%`)
      .execute();
    expect(notices).toEqual([]);
    expect((await storedFor(project)).cursor).toMatchObject({ failures: 4 });
  });

  test('keeps the last real failure when a rate limit refuses a poll while failures in a row are counting', async () => {
    const project = await oneFeed();
    const answers = [err(unavailable), err(unavailable), err(rateLimited)];
    for (const answer of answers) {
      await due(project);
      await pollFeed(database(), options(feeder([answer]).feeder));
    }
    const stored = await storedFor(project);
    expect(stored.cursor).toMatchObject({
      failures: 2,
      last_failure: { code: 'error_tracker_unavailable' },
    });
  });

  test('reads a page as background work, so an extension may keep what is left of a shared quota for steps', async () => {
    await oneFeed();
    const background: boolean[] = [];
    const marking: Feeder = {
      poll: async (_position, signal) => {
        background.push(isBackground(signal));
        return err(unavailable);
      },
    };
    await pollFeed(database(), options(marking));
    expect(background).toEqual([true]);
  });

  test('puts a poll a rate limit refused off until the reset, keeping the refusal for Admins to see, counting no failure and telling nobody', async () => {
    const project = await oneFeed();
    const reset = new Date(Date.now() + 1_200_000);
    for (let polls = 0; polls < 4; polls += 1) {
      await due(project);
      await pollFeed(database(), options(feeder([err({ ...rateLimited, retryAt: reset })]).feeder));
    }
    const feed = await database()
      .selectFrom('feeds')
      .select('id')
      .where('project_id', '=', project)
      .where('archived_at', 'is', null)
      .executeTakeFirstOrThrow();
    const notices = await database()
      .selectFrom('outbox')
      .select('id')
      .where('dedupe_key', 'like', `health:unhealthy:${feed.id}:%`)
      .execute();
    const stored = await storedFor(project);
    expect(notices).toEqual([]);
    expect(stored.cursor).toMatchObject({
      position: null,
      version: 1,
      failures: 0,
      last_failure: { code: 'error_tracker_rate_limited', kind: 'rate_limited' },
    });
    expect(stored.cursor.due_at.getTime()).toBe(reset.getTime());
  });

  test('skips an item that breaks a column limit, records it on the cursor, and commits the rest of the page', async () => {
    const project = await oneFeed();
    const items = [
      card('c-1'),
      card('c-2', { author: { id: 'a'.repeat(301), email: undefined } }),
      card('c-3', { version: '9'.repeat(301) }),
      card('c-4', { author: { id: `author${nul}team`, email: undefined } }),
    ];
    const tally = await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 1, started: 1, outcome: 'caught_up' }),
    );
    expect(stored.cursor).toMatchObject({
      position: 'p-1',
      version: 2,
      failures: 0,
      last_failure: {
        code: 'error_feed_item_invalid',
        kind: 'invalid',
        retry: 'permanent',
        progress: 'refused',
      },
    });
    expect(stored.items.map((item) => item.upstream_id)).toEqual(['c-1']);
  });

  test('strips the NUL character Postgres refuses from the title, body and labels', async () => {
    const project = await oneFeed();
    const item = card('c-1', {
      title: untrusted(`Card${nul} c-1`),
      body: untrusted(`Please${nul} fix it.`),
      labels: [`b${nul}ug`],
    });
    const tally = await pollFeed(database(), options(feeder([ok(page([item], 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(tally).toMatchObject({ ok: true, value: { stored: 1, started: 1 } });
    expect(stored.runs.map((run) => [run.title, run.input])).toMatchObject([
      ['Card c-1', { item: { title: 'Card c-1', body: 'Please fix it.', labels: ['bug'] } }],
    ]);
  });

  test('stores but starts no run for a closed item or one last changed before the feed existed', async () => {
    const project = await oneFeed();
    const items = [
      card('c-1', { state: 'closed' }),
      card('c-2', { version: '2001-01-01T00:00:00.000Z' }),
      card('c-3', { state: 'merged' }),
    ];
    const tally = await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 3, started: 0, outcome: 'caught_up' }),
    );
    expect({ runs: stored.runs, linked: stored.items.map((item) => item.run_id) }).toEqual({
      runs: [],
      linked: [null, null, null],
    });
  });

  test('cancels the unfinished run of a card closed upstream, with the reason, and leaves the other cards alone', async () => {
    const project = await oneFeed();
    await pollFeed(
      database(),
      options(feeder([ok(page([card('c-1'), card('c-2')], 'p-1'))]).feeder),
    );
    await due(project);
    const closed = card('c-1', { state: 'closed', version: '2099-01-02T00:00:00.000Z' });
    await pollFeed(database(), options(feeder([ok(page([closed], 'p-2'))]).feeder));
    const runs = await database()
      .selectFrom('runs')
      .select(['id', 'trigger_key', 'status'])
      .where('project_id', '=', project)
      .orderBy('trigger_key')
      .execute();
    const journal = await database()
      .selectFrom('step_events')
      .select(['actor_kind', 'actor_id', 'data'])
      .where('run_id', '=', runs[0]?.id ?? '')
      .where('type', '=', 'run_cancelled')
      .execute();
    expect(runs.map((run) => [run.trigger_key, run.status])).toEqual([
      ['cards:c-1', 'cancelled'],
      ['cards:c-2', 'pending'],
    ]);
    expect(journal).toEqual([
      {
        actor_kind: 'feeder',
        actor_id: 'cards',
        data: { by: 'cards', reason: 'The card was closed upstream.' },
      },
    ]);
  });

  test('leaves the run of a closed card alone once it opened a pull request, since its own merge may have closed the card', async () => {
    const project = await oneFeed();
    await pollFeed(database(), options(feeder([ok(page([card('c-1')], 'p-1'))]).feeder));
    const run = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    await seedStep(database(), {
      run_id: run.id,
      name: 'draft',
      kind: 'local',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: { pull: { url: 'https://forge.example.com/acme/app/pull/1' } },
    });
    await due(project);
    const closed = card('c-1', { state: 'closed', version: '2099-01-02T00:00:00.000Z' });
    await pollFeed(database(), options(feeder([ok(page([closed], 'p-2'))]).feeder));
    const after = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    expect(after.status).toBe('pending');
  });

  test('keeps a card.closed signal on the run of a closed card that opened a pull request, before its merge wait too, and the run goes on', async () => {
    const project = await oneFeed();
    await pollFeed(database(), options(feeder([ok(page([card('c-1')], 'p-1'))]).feeder));
    const run = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    await seedStep(database(), {
      run_id: run.id,
      name: 'draft',
      kind: 'local',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: { pull: { url: 'https://forge.example.com/acme/app/pull/1' } },
    });
    await due(project);
    const closed = card('c-1', { state: 'closed', version: '2099-01-02T00:00:00.000Z' });
    await pollFeed(database(), options(feeder([ok(page([closed], 'p-2'))]).feeder));
    const after = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    const signals = await database()
      .selectFrom('signals')
      .select(['name', 'sent_by'])
      .where('run_id', '=', run.id)
      .execute();
    expect({ status: after.status, signals }).toEqual({
      status: 'pending',
      signals: [{ name: cardClosedSignal, sent_by: 'cards' }],
    });
  });

  test('cancels a run waiting on a person whose pull request is the closed item itself, as a review of it is', async () => {
    const project = await oneFeed();
    await pollFeed(database(), options(feeder([ok(page([card('c-1')], 'p-1'))]).feeder));
    const run = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    await seedStep(database(), {
      run_id: run.id,
      name: 'checked-out',
      kind: 'local',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: { pull: { url: 'https://tracker.example.com/c-1' } },
    });
    await placeRun(database(), runId.parse(run.id), 'waiting');
    await due(project);
    const closed = card('c-1', { state: 'closed', version: '2099-01-02T00:00:00.000Z' });
    await pollFeed(database(), options(feeder([ok(page([closed], 'p-2'))]).feeder));
    const after = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    const signals = await database()
      .selectFrom('signals')
      .select('name')
      .where('run_id', '=', run.id)
      .execute();
    expect({ status: after.status, signals }).toEqual({ status: 'cancelled', signals: [] });
  });

  test('starts no second run for an item after its feeder is renamed', async () => {
    const project = await oneFeed();
    await pollFeed(database(), options(feeder([ok(page([card('c-1')], 'p-1'))]).feeder));
    const renamed = [
      {
        mount: 'cards',
        name: 'team-cards',
        poll_seconds: 60,
        workflow: 'test.flow',
        tracker: 'none',
      },
    ];
    await transaction(database(), async (open) =>
      ok(await syncFeeds(open, [{ projectId: project, feeders: renamed }])),
    );
    const again = await pollFeed(
      database(),
      options(feeder([ok(page([card('c-1')], 'p-1'))]).feeder),
    );
    const stored = await storedFor(project);
    expect(again).toEqual(
      ok({ feed: 'team-cards', pages: 1, stored: 1, started: 0, outcome: 'caught_up' }),
    );
    expect(stored.runs.map((run) => run.trigger_key)).toEqual(['cards:c-1']);
  });

  test('keeps the feed leased for the whole tick, so a second poller cannot claim it between pages', async () => {
    await oneFeed();
    const between = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const paging: Feeder = {
      poll: async (position) => {
        if (position === null) return ok(page([card('c-1')], 'p-1', false));
        between.resolve();
        await resume.promise;
        return ok(page([card('c-2')], 'p-2'));
      },
    };
    const first = pollFeed(database(), options(paging));
    await between.promise;
    const rival = await pollFeed(database(), options(feeder([ok(page([], 'p-9'))]).feeder));
    resume.resolve();
    expect({ rival, first: await first }).toEqual({
      rival: ok(undefined),
      first: ok({ feed: 'cards', pages: 2, stored: 2, started: 2, outcome: 'caught_up' }),
    });
  });

  test('lets the poller that loses the cursor race write no runs', async () => {
    const project = await oneFeed();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow: Feeder = {
      poll: async () => {
        entered.resolve();
        await release.promise;
        return ok(page([card('a-1')], 'p-a'));
      },
    };
    const losing = pollFeed(database(), options(slow));
    await entered.promise;
    await due(project);
    const winner = await pollFeed(
      database(),
      options(feeder([ok(page([card('b-1')], 'p-b'))]).feeder),
    );
    release.resolve();
    const loser = await losing;
    const stored = await storedFor(project);
    expect({ winner, loser }).toEqual({
      winner: ok({ feed: 'cards', pages: 1, stored: 1, started: 1, outcome: 'caught_up' }),
      loser: ok({ feed: 'cards', pages: 0, stored: 0, started: 0, outcome: 'lost' }),
    });
    expect(stored.cursor).toMatchObject({ position: 'p-b', version: 2 });
    expect(stored.runs.map((run) => run.trigger_key)).toEqual(['cards:b-1']);
    expect(stored.items.map((item) => item.upstream_id)).toEqual(['b-1']);
  });

  test('pages on to its page bound and is due again at once, and stops on a repeated cursor', async () => {
    const bounded = await oneFeed();
    const endless = feeder([
      ok(page([card('c-1')], 'p-1', false)),
      ok(page([card('c-2')], 'p-2', false)),
      ok(page([card('c-3')], 'p-3', false)),
    ]);
    const paged = await pollFeed(database(), options(endless.feeder, 2));
    const afterBound = await storedFor(bounded);
    await oneFeed();
    const repeating = feeder([ok(page([card('c-1')], 'p-1', false))]);
    const repeated = await pollFeed(database(), options(repeating.feeder));
    expect(paged).toEqual(ok({ feed: 'cards', pages: 2, stored: 2, started: 2, outcome: 'more' }));
    expect(endless.asked).toEqual([null, 'p-1']);
    expect(afterBound.cursor.due_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(repeated).toEqual(
      ok({ feed: 'cards', pages: 2, stored: 1, started: 1, outcome: 'caught_up' }),
    );
    expect(repeating.asked).toEqual([null, 'p-1']);
  });

  test('claims nothing when no feed is due', async () => {
    await oneFeed();
    await database()
      .updateTable('cursors')
      .set({ due_at: sql<Date>`now() + interval '1 day'` })
      .execute();
    expect(await pollFeed(database(), options(feeder([ok(page([], 'p-1'))]).feeder))).toEqual(
      ok(undefined),
    );
  });
});

/** Two projects that share the mount cards, with their slugs. */
interface Shared {
  readonly first: ProjectId;
  readonly second: ProjectId;
  readonly slugs: readonly [string, string];
}

/**
 * Creates two projects that both read the mount cards; the sync archives the feeds of earlier tests.
 * @param trackers The tracker each project's feed writes back to.
 * @returns The projects and their slugs.
 */
async function sharedFeeds(
  trackers: readonly [string, string] = ['none', 'none'],
): Promise<Shared> {
  const first = await seedProject(database());
  const second = await seedProject(database());
  const feeders = (tracker: string) => [
    { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker },
  ];
  const synced = await transaction(database(), async (open) =>
    ok(
      await syncFeeds(open, [
        { projectId: first, feeders: feeders(trackers[0]) },
        { projectId: second, feeders: feeders(trackers[1]) },
      ]),
    ),
  );
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
  const rows = await database()
    .selectFrom('projects')
    .select(['id', 'slug'])
    .where('id', 'in', [first, second])
    .execute();
  const slugOf = (id: ProjectId) => rows.find((row) => row.id === id)?.slug ?? 'missing';
  return { first, second, slugs: [slugOf(first), slugOf(second)] };
}

/**
 * The routing of the shared mount.
 * @param shared The two projects.
 * @param defaultProject The default project's slug, if any.
 * @returns The routes by mount.
 */
function routesFor(shared: Shared, defaultProject?: string): ReadonlyMap<string, Routing> {
  const [one, two] = shared.slugs;
  const projects = [
    { name: one, names: [one] },
    { name: two, names: [two] },
  ];
  return new Map([
    ['cards', defaultProject === undefined ? { projects } : { projects, defaultProject }],
  ]);
}

/**
 * Polls both feeds of the shared mount once each, both due now.
 * @param shared The two projects.
 * @param items The page both feeds read.
 * @param routes The routing.
 * @returns The two tallies.
 */
async function pollBoth(
  shared: Shared,
  items: readonly FeedItem[],
  routes: ReadonlyMap<string, Routing>,
) {
  await due(shared.first);
  await due(shared.second);
  const source = feeder([ok(page(items, crypto.randomUUID()))]).feeder;
  const tick = { ...options(source), routes };
  return [await pollFeed(database(), tick), await pollFeed(database(), tick)];
}

/**
 * The trigger keys of a project's runs.
 * @param project The project.
 * @returns The keys, sorted.
 */
async function keysOf(project: ProjectId): Promise<readonly string[]> {
  return (await storedFor(project)).runs.map((run) => run.trigger_key);
}

describe('pollFeed on a mount several projects share', () => {
  test("reads the mount once a tick and stores each item once, run with its project's own feed and trust", async () => {
    const shared = await sharedFeeds(['none', 'board']);
    const [one, two] = shared.slugs;
    await due(shared.first);
    await due(shared.second);
    const author = { id: 'author-two', email: 'two@example.com' };
    const source = feeder([ok(page([card('c-1', { labels: [two], author })], 'p-1'))]);
    const access = {
      grants: [{ email: 'two@example.com', role: 'operator', project: two }],
      bots: ['edgar@example.com'],
    };
    const tick = { ...options(source.feeder), access, routes: routesFor(shared, one) };
    const tallies = [await pollFeed(database(), tick), await pollFeed(database(), tick)];
    const items = await database()
      .selectFrom('feed_items')
      .innerJoin('feeds', 'feeds.id', 'feed_items.feed_id')
      .select(['feed_items.upstream_id', 'feed_items.trust'])
      .where('feeds.project_id', 'in', [shared.first, shared.second])
      .execute();
    const { runs } = await storedFor(shared.second);
    expect(source.asked).toEqual([null]);
    expect(tallies[1]).toEqual(ok(undefined));
    expect(items).toEqual([{ upstream_id: 'c-1', trust: 'team' }]);
    expect(runs.map((run) => [run.trigger_key, run.settings])).toEqual([
      [
        'cards:c-1',
        {
          mode: 'feeder_team',
          feed: 'cards',
          tracker: 'board',
          card: cardIdOf(`${shared.second}:cards:c-1`),
          intake: { author },
        },
      ],
    ]);
  });

  test('starts each item once, in the project a label, the text or the default names', async () => {
    const shared = await sharedFeeds();
    const [one, two] = shared.slugs;
    const items = [
      card('c-1', { labels: [`svc:${two}`] }),
      card('c-2', { labels: [], title: untrusted(`${two} is down`) }),
      card('c-3', { labels: [], title: untrusted('Something fails') }),
      card('c-4', { labels: [one, two] }),
    ];
    const tallies = await pollBoth(shared, items, routesFor(shared, one));
    expect(await keysOf(shared.first)).toEqual(['cards:c-3', 'cards:c-4']);
    expect(await keysOf(shared.second)).toEqual(['cards:c-1', 'cards:c-2']);
    const notes = tallies.flatMap((tally) => (tally.ok ? (tally.value?.routing ?? []) : []));
    expect(notes).toEqual([{ item: 'c-4', project: one, rule: 'default', conflict: true }]);
  });

  test('starts an item no label or name routes in the project whose repository holds its commit, and leaves an item with no commit to the default', async () => {
    const shared = await sharedFeeds();
    const [one, two] = shared.slugs;
    const repositories = (slug: string) => [
      { forge: 'github', name: `acme/${slug}` as const, branch: 'main' },
    ];
    const projects = [
      { name: one, names: [one], repositories: repositories(one) },
      { name: two, names: [two], repositories: repositories(two) },
    ];
    const routes = new Map<string, Routing>([['cards', { projects, defaultProject: one }]]);
    const forge: Forge = {
      head: unanswered,
      branch: unanswered,
      commit: unanswered,
      pull: unanswered,
      findPull: unanswered,
      openDraft: unanswered,
      checks: unanswered,
      rerun: unanswered,
      ready: unanswered,
      hasCommit: async (repository, commit) =>
        ok(
          repository === `acme/${two}` && commit === '3f2a9c1'
            ? '3f2a9c1'.padEnd(40, '0')
            : undefined,
        ),
    };
    const items = [
      card('c-1', {
        labels: ['incident', 'error', 'svc:gce_instance'],
        title: untrusted('Cloud Logging · gce_instance: cache flush failed'),
        body: untrusted('cache flush failed | git: 3f2a9c1'),
        commit: '3f2a9c1',
      }),
      card('c-2', { labels: [], title: untrusted('Something fails') }),
    ];
    await due(shared.first);
    await due(shared.second);
    const source = feeder([ok(page(items, crypto.randomUUID()))]).feeder;
    const tick = {
      ...options(source),
      routes,
      commits: commitChecksOf(new Map([['github', forge]])),
    };
    await pollFeed(database(), tick);
    await pollFeed(database(), tick);
    expect(await keysOf(shared.first)).toEqual(['cards:c-2']);
    expect(await keysOf(shared.second)).toEqual(['cards:c-1']);
  });

  test('holds an item whose commit no forge can answer for, then routes it by the rules after the commit after an hour, noting why', async () => {
    const shared = await sharedFeeds();
    const [one, two] = shared.slugs;
    const repositories = (slug: string) => [
      { forge: 'github', name: `acme/${slug}` as const, branch: 'main' },
    ];
    const projects = [
      { name: one, names: [one], repositories: repositories(one) },
      { name: two, names: [two], repositories: repositories(two) },
    ];
    const routes = new Map<string, Routing>([['cards', { projects, defaultProject: one }]]);
    const forge: Forge = {
      head: unanswered,
      branch: unanswered,
      commit: unanswered,
      pull: unanswered,
      findPull: unanswered,
      openDraft: unanswered,
      checks: unanswered,
      rerun: unanswered,
      ready: unanswered,
      hasCommit: unanswered,
    };
    const items = [
      card('c-1', {
        labels: ['incident'],
        title: untrusted('cache flush failed'),
        commit: '3f2a9c1',
      }),
    ];
    const clock = { now: Date.parse('2026-12-04T04:00:00.000Z') };
    const commits = commitChecksOf(new Map([['github', forge]]), () => clock.now);
    const pages = [ok(page(items, crypto.randomUUID())), ok(page(items, crypto.randomUUID()))];
    const tick = { ...options(feeder(pages).feeder), routes, commits };
    await due(shared.first);
    const held = await pollFeed(database(), tick);
    expect(held.ok && held.value?.outcome).toBe('more');
    expect(held.ok ? held.value?.held : undefined).toMatchObject({
      mount: 'cards',
      since: '2026-12-04T04:00:00.000Z',
    });
    expect([...(await keysOf(shared.first)), ...(await keysOf(shared.second))]).toEqual([]);
    clock.now += 60 * 60_000;
    await due(shared.first);
    const fell = await pollFeed(database(), tick);
    expect(await keysOf(shared.first)).toEqual(['cards:c-1']);
    expect(fell.ok ? fell.value?.routing : undefined).toEqual([
      { item: 'c-1', project: one, rule: 'default', commit: 'unknown' },
    ]);
  });

  test('starts no run for an item that routes nowhere, and notes it once from the lead project', async () => {
    const shared = await sharedFeeds();
    const [one, two] = shared.slugs;
    const items = [
      card('c-1', { labels: [], title: untrusted('Something fails') }),
      card('c-2', { labels: [one, two] }),
    ];
    const tallies = await pollBoth(shared, items, routesFor(shared));
    expect([...(await keysOf(shared.first)), ...(await keysOf(shared.second))]).toEqual([]);
    const notes = tallies.flatMap((tally) => (tally.ok ? (tally.value?.routing ?? []) : []));
    expect(notes).toEqual([
      { item: 'c-1', project: undefined, rule: 'nowhere' },
      { item: 'c-2', project: undefined, rule: 'nowhere', conflict: true },
    ]);
  });

  test('keeps a card with the project that first ran it when a later version names another', async () => {
    const shared = await sharedFeeds();
    const [one, two] = shared.slugs;
    await pollBoth(shared, [card('c-1', { labels: [two] })], routesFor(shared));
    const moved = card('c-1', { labels: [one], version: '2099-01-02T00:00:00.000Z' });
    await pollBoth(shared, [moved], routesFor(shared));
    expect(await keysOf(shared.first)).toEqual([]);
    expect(await keysOf(shared.second)).toEqual(['cards:c-1']);
  });

  test('gives a later version to the project that ran the card last, where it was moved', async () => {
    const shared = await sharedFeeds();
    const [, two] = shared.slugs;
    await pollBoth(shared, [card('c-1', { labels: [two] })], routesFor(shared));
    const first = (await storedFor(shared.second)).runs[0];
    if (first === undefined) throw new Error('no run started');
    const copied = await database()
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', first.id)
      .executeTakeFirstOrThrow();
    const { id } = await database()
      .insertInto('runs')
      .values({
        project_id: shared.first,
        workflow: copied.workflow,
        workflow_fingerprint: copied.workflow_fingerprint,
        release: copied.release,
        trigger_key: copied.trigger_key,
        title: copied.title,
        ticket: copied.ticket,
        budget_micro_usd: copied.budget_micro_usd,
        deadline_at: copied.deadline_at,
        settings: jsonb({ mode: 'feeder_team', feed: 'cards', tracker: 'none' }),
        input: jsonb({}),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const later = card('c-1', { labels: [two], version: '2099-01-02T00:00:00.000Z' });
    await pollBoth(shared, [later], routesFor(shared));
    const items = await database()
      .selectFrom('feed_items')
      .select(['upstream_version', 'run_id'])
      .where('upstream_id', '=', 'c-1')
      .where('upstream_version', '=', '2099-01-02T00:00:00.000Z')
      .where('run_id', 'in', [id, first.id])
      .execute();
    expect(items.map((item) => item.run_id)).toEqual([id]);
  });

  test('starts a run in every project without routing, which is why a shared mount needs it', async () => {
    const shared = await sharedFeeds();
    await pollBoth(shared, [card('c-1')], new Map());
    expect(await keysOf(shared.first)).toEqual(['cards:c-1']);
    expect(await keysOf(shared.second)).toEqual(['cards:c-1']);
  });
});

/**
 * Starts a card's run in a project's feed, ends it as a move ends it, and copies it into a new project that reads no feed of the mount, as a move there starts it: under the first project's feed, which it names as `feed_project`.
 * @returns The project that owns the feed, and the moved run.
 */
async function movedAway(): Promise<{ readonly home: ProjectId; readonly moved: string }> {
  const home = await oneFeed();
  await pollOnce(home, [card('c-1')]);
  await finish(home, 'succeeded');
  const first = await database()
    .selectFrom('runs')
    .selectAll()
    .where('project_id', '=', home)
    .executeTakeFirstOrThrow();
  const elsewhere = await seedProject(database());
  const { id } = await database()
    .insertInto('runs')
    .values({
      project_id: elsewhere,
      workflow: first.workflow,
      workflow_fingerprint: first.workflow_fingerprint,
      release: first.release,
      trigger_key: first.trigger_key,
      title: first.title,
      ticket: first.ticket,
      budget_micro_usd: first.budget_micro_usd,
      deadline_at: first.deadline_at,
      settings: jsonb({ mode: 'feeder_team', feed: 'cards', feed_project: home, tracker: 'none' }),
      input: jsonb({}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { home, moved: id };
}

describe('pollFeed on a card moved to a project that reads no feed of its mount', () => {
  test('gives a later version to the moved run', async () => {
    const { home, moved } = await movedAway();
    await pollOnce(home, [card('c-1', { version: day(2), labels: ['bug', 'later'] })]);
    const item = await database()
      .selectFrom('feed_items')
      .innerJoin('feeds', 'feeds.id', 'feed_items.feed_id')
      .select('feed_items.run_id')
      .where('feeds.project_id', '=', home)
      .where('feed_items.upstream_version', '=', day(2))
      .executeTakeFirstOrThrow();
    expect(item.run_id).toBe(moved);
  });

  test('starts the next run of a later version in the project the card moved to, under the feed that owns it, once the moved run ended', async () => {
    const { home, moved } = await movedAway();
    await placeRun(database(), runId.parse(moved), 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'succeeded', finished_at: sql<Date>`now()` })
      .where('id', '=', moved)
      .execute();
    const edited = card('c-1', { version: day(2), title: untrusted('Fix the footer') });
    await pollOnce(home, [edited]);
    const movedTo = await database()
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', moved)
      .executeTakeFirstOrThrow();
    const next = await database()
      .selectFrom('runs')
      .select(['project_id', 'settings'])
      .where('trigger_key', '=', 'cards:c-1:recurrence:1')
      .where('project_id', '=', movedTo.project_id)
      .executeTakeFirstOrThrow();
    expect(next.settings).toMatchObject({ feed: 'cards', feed_project: home });
  });

  test('ends the moved run that waits on a person when a new request comes', async () => {
    const home = await oneFeed();
    await pollOnce(home, [card('c-1', { request: 'head-a' })]);
    const away = await seedProject(database());
    const run = await database()
      .updateTable('runs')
      .set((row) => ({
        project_id: away,
        settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: home })}`,
      }))
      .where('project_id', '=', home)
      .returning('id')
      .executeTakeFirstOrThrow();
    await waitOnPerson(away);
    await pollOnce(home, [card('c-1', { version: day(2), request: 'head-b' })]);
    const ended = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    expect(ended.status).toBe('cancelled');
  });

  test('reads a feed_project that is not a uuid as no move, and the poll goes on', async () => {
    const home = await oneFeed();
    await pollOnce(home, [card('c-1')]);
    const away = await seedProject(database());
    const run = await database()
      .updateTable('runs')
      .set((row) => ({
        project_id: away,
        settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: 'not-a-uuid' })}`,
      }))
      .where('project_id', '=', home)
      .returning('id')
      .executeTakeFirstOrThrow();
    const later = card('c-1', { version: day(2), state: 'closed' });
    expect(await pollOnce(home, [later, card('c-2')])).toBe(1);
    const kept = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    expect(kept.status).toBe('pending');
  });

  test('cancels the moved run when the card is closed upstream', async () => {
    const { home, moved } = await movedAway();
    await pollOnce(home, [card('c-1', { version: day(2), state: 'closed' })]);
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', moved)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('cancelled');
  });
});

const carried = z.object({
  riders: z.array(z.object({ upstreamId: z.string() })).default([]),
});

/**
 * Reads a project's runs with the cards each carries besides its own, and whether it still waits for its batch to fill.
 * @param project The project.
 * @returns Each run's trigger key, batch, riders and wait, by trigger key.
 */
async function batchesOf(project: ProjectId) {
  const runs = await database()
    .selectFrom('runs')
    .select(['id', 'trigger_key', 'settings', 'input'])
    .select(sql<boolean>`ready_at > now()`.as('waits'))
    .where('project_id', '=', project)
    .orderBy('trigger_key')
    .execute();
  return runs.map((run) => ({
    id: run.id,
    key: run.trigger_key,
    batch: z.object({ batch: z.string().optional() }).parse(run.settings).batch,
    riders: carried.parse(run.input).riders.map((rider) => rider.upstreamId),
    waits: run.waits,
  }));
}

describe('pollFeed on a feed that batches findings', () => {
  const batch = { max: 2, wait_minutes: 15 };
  const finding = (id: string, overrides: Partial<FeedItem> = {}): FeedItem =>
    card(id, { batch: 'dependencies', ...overrides });

  test('gathers team findings of one kind into one waiting run, and starts another past the batch size', async () => {
    const project = await oneFeed({ batch });
    const source = feeder([ok(page([finding('d-1'), finding('d-2'), finding('d-3')], 'p-1'))]);
    const tally = await pollFeed(database(), options(source.feeder));
    const runs = await batchesOf(project);
    expect(tally).toMatchObject(ok({ stored: 3, started: 2 }));
    expect(runs.map(({ id: _id, ...run }) => run)).toEqual([
      { key: 'cards:d-1', batch: 'dependencies', riders: ['d-2'], waits: true },
      { key: 'cards:d-3', batch: 'dependencies', riders: [], waits: true },
    ]);
    const stored = await storedFor(project);
    expect(stored.items.map((item) => runs.findIndex((run) => run.id === item.run_id))).toEqual([
      0, 0, 1,
    ]);
  });

  test('works alone a finding with no kind, an outside finding, and every finding of a feed that does not batch', async () => {
    const project = await oneFeed({ batch });
    const outside = { author: { id: 'stranger', email: 'x@example.com' } };
    const items = [finding('d-1'), card('d-2'), finding('d-3', outside)];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    expect((await batchesOf(project)).map(({ id: _id, ...run }) => run)).toEqual([
      { key: 'cards:d-1', batch: 'dependencies', riders: [], waits: true },
      { key: 'cards:d-2', batch: undefined, riders: [], waits: false },
      { key: 'cards:d-3', batch: undefined, riders: [], waits: false },
    ]);
    const plain = await oneFeed();
    await pollFeed(
      database(),
      options(feeder([ok(page([finding('e-1'), finding('e-2')], 'p-1'))]).feeder),
    );
    expect((await batchesOf(plain)).map((run) => [run.key, run.riders, run.waits])).toEqual([
      ['cards:e-1', [], false],
      ['cards:e-2', [], false],
    ]);
  });

  test('links a later version of a carried finding to its batch run, and starts no run for it', async () => {
    const project = await oneFeed({ batch });
    const later = { version: '2099-01-02T00:00:00.000Z' };
    const source = feeder([
      ok(page([finding('d-1'), finding('d-2')], 'p-1')),
      ok(page([finding('d-2', later)], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await due(project);
    const tally = await pollFeed(database(), options(source.feeder));
    const runs = await batchesOf(project);
    expect(tally).toMatchObject(ok({ stored: 1, started: 0 }));
    expect(runs.map((run) => [run.key, run.riders])).toEqual([['cards:d-1', ['d-2']]]);
    const stored = await storedFor(project);
    expect(stored.items.map((item) => runs.findIndex((run) => run.id === item.run_id))).toEqual([
      0, 0, 0,
    ]);
  });

  test('starts a new batch once the waiting one is due, so a run that began carries no new card', async () => {
    const project = await oneFeed({ batch });
    const source = feeder([ok(page([finding('d-1')], 'p-1')), ok(page([finding('d-2')], 'p-2'))]);
    await pollFeed(database(), options(source.feeder));
    await sql`UPDATE runs SET ready_at = now() - interval '1 second' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    await pollFeed(database(), options(source.feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders, run.waits])).toEqual([
      ['cards:d-1', [], false],
      ['cards:d-2', [], true],
    ]);
  });

  /**
   * Seeds a batch run waiting to fill in a project, under a feed named `cards`, owned by another project when one is named.
   * @param project The project.
   * @param key The run's trigger key, of the mount its feed reads.
   * @param home The project that owns the feed, if not this one.
   * @returns The run.
   */
  async function waitingBatch(project: ProjectId, key: string, home?: ProjectId): Promise<string> {
    const run = await seedRun(database(), project, key);
    const owner = home === undefined ? {} : { feed_project: home };
    const settings = { mode: 'feeder_team', feed: 'cards', tracker: 'none', batch: 'dependencies' };
    await database()
      .updateTable('runs')
      .set({
        settings: jsonb({ ...settings, ...owner }),
        input: jsonb({ riders: [] }),
        ready_at: sql<Date>`now() + interval '15 minutes'`,
      })
      .where('id', '=', run)
      .execute();
    return run;
  }

  /**
   * Reads the cards a run carries besides its own.
   * @param run The run.
   * @returns Their upstream ids.
   */
  async function ridersOf(run: string): Promise<readonly string[]> {
    const row = await database()
      .selectFrom('runs')
      .select('input')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    return carried.parse(row.input).riders.map((rider) => rider.upstreamId);
  }

  test("never puts a project's own finding into a batch there that runs under another project's feed of the same name", async () => {
    const project = await oneFeed({ batch });
    const other = await waitingBatch(project, 'acme-scanner:x-1', await seedProject(database()));
    await pollOnce(project, [finding('e-1')]);
    expect(await ridersOf(other)).toEqual([]);
  });

  test("never puts a moved finding into a batch of the project it moved to that runs under that project's own feed of the same name", async () => {
    const home = await oneFeed({ batch });
    await pollOnce(home, [finding('d-1')]);
    const away = await seedProject(database());
    await database()
      .updateTable('runs')
      .set((row) => ({
        project_id: away,
        status: 'cancelled',
        finished_at: sql<Date>`now()`,
        settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: home })}`,
      }))
      .where('project_id', '=', home)
      .execute();
    const own = await waitingBatch(away, 'acme-other:y-1');
    await pollOnce(home, [finding('d-1', { version: day(2), body: untrusted('Bump it.') })]);
    expect(await ridersOf(own)).toEqual([]);
  });

  test('starts a new batch when the waiting run was claimed and requeued, so a run that began carries no new card', async () => {
    const project = await oneFeed({ batch });
    const source = feeder([ok(page([finding('d-1')], 'p-1')), ok(page([finding('d-2')], 'p-2'))]);
    await pollFeed(database(), options(source.feeder));
    await sql`UPDATE runs SET epoch = 1, ready_at = now() + interval '1 minute' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    await pollFeed(database(), options(source.feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders, run.waits])).toEqual([
      ['cards:d-1', [], true],
      ['cards:d-2', [], true],
    ]);
  });
});

/**
 * Creates one project with two team feeds on two mounts, as two scanners, and the options of a tick over both.
 * @param batch The batch settings of the first feed, if it batches.
 * @returns The project and the options of a tick that reads each mount's page.
 */
async function twoScanners(batch?: FeederEntry['batch']) {
  const project = await seedProject(database());
  const feeders = ['cards', 'scan'].map((mount) => ({
    mount,
    name: mount,
    poll_seconds: 60,
    workflow: 'test.flow',
    tracker: 'none',
    trust: 'team' as const,
    ...(batch === undefined || mount !== 'cards' ? {} : { batch }),
  }));
  const synced = await transaction(database(), async (open) =>
    ok(await syncFeeds(open, [{ projectId: project, feeders }])),
  );
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
  const tick = (pages: Readonly<Record<'cards' | 'scan', readonly FeedItem[]>>): PollOptions => {
    const mounted = (mount: 'cards' | 'scan') => ({
      feeder: feeder([ok(page(pages[mount], crypto.randomUUID()))]).feeder,
      kind: mount,
    });
    return {
      ...options(feeder([]).feeder),
      feeders: new Map([
        ['cards', mounted('cards')],
        ['scan', mounted('scan')],
      ]),
    };
  };
  return { project, tick };
}

/**
 * Polls every due feed of a project once.
 * @param project The project.
 * @param tick The tick's options.
 * @returns Once both feeds polled.
 */
async function pollEach(project: ProjectId, tick: PollOptions): Promise<void> {
  await due(project);
  await pollFeed(database(), tick);
  await pollFeed(database(), tick);
}

describe('pollFeed on findings that name what one change fixes', () => {
  const author = { id: 'finding:scanner', email: undefined };
  const finding = (id: string, overrides: Partial<FeedItem> = {}): FeedItem =>
    card(id, { author, ...overrides });
  const kind = (id: string, batch: string, targets: readonly string[]) =>
    finding(id, { batch, targets });
  const batch = { max: 3, wait_minutes: 15 };

  test('carries a finding on the waiting batch of its feed that fixes its package, whatever its kind, before the older batch of its kind', async () => {
    const project = await oneFeed({ trust: 'team', batch });
    const items = [
      kind('d-1', 'dependencies', ['api|npm|lodash']),
      kind('d-2', 'containers', ['api|npm|tar']),
      kind('d-3', 'dependencies', ['api|npm|tar']),
    ];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders])).toEqual([
      ['cards:d-1', []],
      ['cards:d-2', ['d-3']],
    ]);
    const stored = await storedFor(project);
    expect(stored.runs.find((run) => run.trigger_key === 'cards:d-1')?.input).toMatchObject({
      item: { targets: ['api|npm|lodash'] },
    });
  });

  test('carries whether a fix exists and the places a finding names on the run and its riders, each place once, and nothing for a finding with no word', async () => {
    const project = await oneFeed({ trust: 'team', batch });
    const long = `${'a/'.repeat(300)}package.json`;
    const items = [
      finding('d-1', {
        batch: 'dependencies',
        fixable: false,
        places: ['api/package.json', 'api/package.json', ' ', long],
      }),
      finding('d-2', { batch: 'dependencies', fixable: true }),
      finding('d-3', { batch: 'dependencies' }),
    ];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    const input = stored.runs.find((run) => run.trigger_key === 'cards:d-1')?.input;
    expect(input).toMatchObject({
      item: { fixable: false, places: ['api/package.json'] },
      riders: [{ fixable: true }, {}],
    });
    expect(JSON.stringify(input)).not.toContain('"places":[]');
  });

  test.each([
    ['nobody may stop', sql`cancel_requested_at = now()`],
    ['no worker took', sql`epoch = 1`],
    ['still waits', sql`ready_at = now() - interval '1 second'`],
  ])('carries a finding only on a batch that %s', async (_case, change) => {
    const project = await oneFeed({ trust: 'team', batch });
    const source = feeder([
      ok(page([kind('d-1', 'dependencies', ['api|npm|tar'])], 'p-1')),
      ok(page([kind('d-2', 'containers', ['api|npm|tar'])], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await sql`UPDATE runs SET ${change} WHERE project_id = ${project}`.execute(database());
    await due(project);
    await pollFeed(database(), options(source.feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders])).toEqual([
      ['cards:d-1', []],
      ['cards:d-2', []],
    ]);
  });

  test.each(['running', 'succeeded'] as const)(
    'carries no finding on a batch that is %s',
    async (status) => {
      const project = await oneFeed({ trust: 'team', batch });
      const source = feeder([
        ok(page([kind('d-1', 'dependencies', ['api|npm|tar'])], 'p-1')),
        ok(page([kind('d-2', 'containers', ['api|npm|tar'])], 'p-2')),
      ]);
      await pollFeed(database(), options(source.feeder));
      const [lead] = await batchesOf(project);
      if (lead === undefined) throw new Error('d-1 started no batch');
      await placeRun(database(), runId.parse(lead.id), status);
      await due(project);
      await pollFeed(database(), options(source.feeder));
      expect((await batchesOf(project)).map((run) => [run.key, run.riders])).toEqual([
        ['cards:d-1', []],
        ['cards:d-2', []],
      ]);
    },
  );

  test('carries no finding on a full batch that fixes its package', async () => {
    const project = await oneFeed({ trust: 'team', batch: { max: 2, wait_minutes: 15 } });
    const items = [
      kind('d-1', 'a', ['api|npm|tar']),
      kind('d-2', 'a', ['api|npm|zlib']),
      kind('d-3', 'b', ['api|npm|tar']),
    ];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders])).toEqual([
      ['cards:d-1', ['d-2']],
      ['cards:d-3', []],
    ]);
  });

  test('carries no finding of another trust, another ecosystem, or with a package the batch does not fix', async () => {
    const project = await oneFeed({ trust: 'team', batch });
    const outside = { id: 'stranger', email: 'x@example.com' };
    const items = [
      kind('d-1', 'dependencies', ['api|npm|tar']),
      kind('d-2', 'containers', ['api|deb|tar']),
      kind('d-3', 'containers', ['api|npm|tar', 'api|npm|qs']),
      card('d-4', { batch: 'containers', targets: ['api|npm|tar'], author: outside }),
    ];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    expect((await batchesOf(project)).map((run) => [run.key, run.riders])).toEqual([
      ['cards:d-1', []],
      ['cards:d-2', ['d-3']],
      ['cards:d-4', []],
    ]);
  });

  test('starts a run for each finding of one package on a feed that does not batch, and from another feed', async () => {
    const { project, tick } = await twoScanners();
    const high = kind('h-1', 'dependencies', ['api|npm|tar']);
    const medium = kind('m-1', 'dependencies', ['api|npm|tar']);
    await pollEach(
      project,
      tick({ cards: [high, medium], scan: [kind('s-1', 'dependencies', ['api|npm|tar'])] }),
    );
    expect(await keysOf(project)).toEqual(['cards:h-1', 'cards:m-1', 'scan:s-1']);
  });

  test('keeps no fix target of a finding that names more than a run can carry, or a blank one', async () => {
    const project = await oneFeed({ trust: 'team' });
    const many = Array.from({ length: 101 }, (_, index) => `api|npm|p${index}`);
    const items = [
      finding('f-1', { targets: many }),
      finding('f-2', { targets: ['api|npm|tar', ' '] }),
    ];
    await pollFeed(database(), options(feeder([ok(page(items, 'p-1'))]).feeder));
    const stored = await storedFor(project);
    expect(stored.runs).toHaveLength(2);
    for (const run of stored.runs) expect(run.input).not.toHaveProperty('item.targets');
  });
});

const fix = '1'.repeat(40);
const shipped = '2'.repeat(40);
const older = '3'.repeat(40);

const fixWatch = {
  releases: 'deploys',
  service: 'api',
  environment: 'production',
  forge: 'code',
  repository: 'acme/api',
  commit: fix,
  deadline: '2099-01-01T00:00:00.000Z',
};

const unanswered = async () => err(rateLimited);

/**
 * The checks a sighting is judged by: a forge where only the shipped build holds the fix, and releases that answer as given.
 * @param running What the releases answer, counted.
 * @returns The checks, and how many times the releases were asked.
 */
function fixChecks(running: Releases['running']): {
  readonly checks: FixChecks;
  readonly asked: number[];
} {
  const asked: number[] = [];
  const forge: Forge = {
    head: unanswered,
    branch: unanswered,
    commit: unanswered,
    pull: unanswered,
    findPull: unanswered,
    openDraft: unanswered,
    checks: unanswered,
    rerun: unanswered,
    ready: unanswered,
    contains: async (_repository, ancestor, build) => ok(ancestor === fix && build === shipped),
  };
  const releases: Releases = {
    running: async (target, signal) => {
      asked.push(1);
      return running(target, signal);
    },
  };
  return {
    asked,
    checks: {
      releases: new Map([['deploys', releases]]),
      forges: new Map([['code', forge]]),
      held: new Map(),
    },
  };
}

const shippedEverywhere: Releases['running'] = async () =>
  ok({
    kind: 'placed',
    fleets: [{ fleet: 'main', commit: shipped, deployedAt: '2026-01-01T00:00:00.000Z' }],
  });

/**
 * Seeds the run that fixed a card: succeeded, its card on the tracker mount, and, when its project names releases, the deploy wait it went through.
 * @param project The project.
 * @param id The card's upstream id.
 * @param released Whether the project names releases, so the run waited for its fix to deploy.
 * @param seeded The run's trigger key and the tracker its card writes back to.
 * @returns The run id.
 */
async function fixedRun(
  project: ProjectId,
  id: string,
  released: boolean = true,
  seeded: { readonly key?: string; readonly tracker?: string } = {},
): Promise<RunId> {
  const run = await seedRun(database(), project, seeded.key ?? `cards:${id}`);
  await placeRun(database(), run, 'running');
  await database()
    .updateTable('runs')
    .set({
      status: 'succeeded',
      finished_at: sql<Date>`now()`,
      ticket: id,
      settings: jsonb({ mode: 'feeder_team', feed: 'cards', tracker: seeded.tracker ?? 'tracker' }),
    })
    .where('id', '=', run)
    .execute();
  if (released)
    await seedStep(database(), {
      run_id: run,
      name: 'deployed',
      kind: 'wait',
      status: 'succeeded',
      finished_at: new Date(),
      input: JSON.stringify(fixWatch),
    });
  return run;
}

/**
 * Seeds a card's run that failed, and the retry of it that fixed the card through a deploy wait.
 * @param project The project.
 * @param id The card's upstream id.
 * @param input The input the first run started with, which the retry copies.
 * @returns The retry's run id.
 */
async function fixedRetry(project: ProjectId, id: string, input: JsonValue): Promise<RunId> {
  const first = await seedRun(database(), project, `cards:${id}`);
  await placeRun(database(), first, 'running');
  await database()
    .updateTable('runs')
    .set({
      status: 'failed',
      finished_at: sql<Date>`now()`,
      failure: jsonb({ code: 'error_test_failed' }),
      ticket: id,
      input: jsonb(input),
    })
    .where('id', '=', first)
    .execute();
  const retry = await fixedRun(project, id, true, { key: `retry:${first}:1:0` });
  await database()
    .updateTable('runs')
    .set({ retry_of: first, retry_from_stage: 0, input: jsonb(input) })
    .where('id', '=', retry)
    .execute();
  return retry;
}

/**
 * Reads the writes owed to a card.
 * @param id The card's upstream id.
 * @returns The extension of each, whether its slot is a recurrence comment, and its run.
 */
async function owedTo(id: string) {
  const rows = await database()
    .selectFrom('owed_writes')
    .select(['extension', 'slot', 'run_id'])
    .where('target', '=', id)
    .execute();
  return rows.map((row) => [row.extension, row.slot.startsWith('comment:recurrence:'), row.run_id]);
}

describe('pollFeed on a sighting of a fixed card', () => {
  test('tells the fixed card once a day when the build seen lacks the fix, and starts no run', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRun(project, id);
    const { checks, asked } = fixChecks(shippedEverywhere);
    const source = feeder([
      ok(page([card(id, { seenCommit: older })], 'p-1')),
      ok(page([card(id, { seenCommit: older, version: '2099-01-02T00:00:00.000Z' })], 'p-2')),
    ]);
    const first = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    await due(project);
    await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(first).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 1, started: 0, outcome: 'caught_up' }),
    );
    expect(await keysOf(project)).toEqual([`cards:${id}`]);
    expect(asked).toEqual([]);
    expect(await owedTo(id)).toEqual([['tracker', true, fixed]]);
  });

  test('tells the fixed card why when the build seen cannot be placed, and starts no run', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRun(project, id);
    const { checks, asked } = fixChecks(async () => err(rateLimited));
    const source = feeder([ok(page([card(id, { environment: 'production' })], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 0, outcome: 'caught_up' }));
    expect(asked).toEqual([1]);
    expect(await keysOf(project)).toEqual([`cards:${id}`]);
    expect(await owedTo(id)).toEqual([['tracker', true, fixed]]);
    const told = await database()
      .selectFrom('owed_writes')
      .select('desired')
      .where('target', '=', id)
      .executeTakeFirstOrThrow();
    const text = JSON.stringify(told.desired);
    expect(text).toContain(rateLimited.code);
    expect(text).not.toContain(rateLimited.message);
  });

  test('starts a recurrence of the fixed run when the build seen holds the fix, carrying the sighting', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRun(project, id);
    const { checks } = fixChecks(shippedEverywhere);
    const seen = { seenAt: '2026-06-01T00:00:00.000Z', environment: 'production' };
    const source = feeder([ok(page([card(id, seen)], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    const stored = await storedFor(project);
    const recurrence = stored.runs.find((run) => run.trigger_key === `cards:${id}:recurrence:1`);
    expect(recurrence?.input).toMatchObject({
      recurrenceOf: fixed,
      item: { upstreamId: id, ...seen },
    });
    expect(stored.items.map((item) => item.run_id)).toEqual([recurrence?.id ?? null]);
    expect(await owedTo(id)).toEqual([]);
  });

  test('judges a sighting by the retry that fixed the card when its first run failed', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRetry(project, id, { trust: 'team', item: { upstreamId: id } });
    const { checks } = fixChecks(shippedEverywhere);
    const seen = { seenAt: '2026-06-01T00:00:00.000Z', environment: 'production' };
    const source = feeder([ok(page([card(id, seen)], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    const recurrence = (await storedFor(project)).runs.find(
      (run) => run.trigger_key === `cards:${id}:recurrence:1`,
    );
    expect(recurrence?.input).toMatchObject({ recurrenceOf: fixed });
  });

  test('notes the fixed run and why when a sighting starts no run and its card writes back nowhere', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRun(project, id, true, { tracker: 'none' });
    const { checks } = fixChecks(shippedEverywhere);
    const source = feeder([ok(page([card(id, { seenCommit: older })], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(
      ok({
        started: 0,
        untold: [{ item: id, run: fixed, reason: 'the build seen does not hold the fix yet' }],
      }),
    );
    expect(await owedTo(id)).toEqual([]);
  });

  test('keeps what a sighting says on its stored item, and leaves out what is not well formed', async () => {
    const project = await oneFeed();
    const [good, bad] = [`s-${crypto.randomUUID()}`, `s-${crypto.randomUUID()}`];
    const seen = { seenAt: '2026-06-01T00:10:00.000Z', fingerprint: 'kind-a' };
    const source = feeder([
      ok(
        page(
          [
            card(good, { ...seen, firstSeenAt: '2026-06-01T00:00:00.000Z', seenCount: 3 }),
            card(bad, { firstSeenAt: 'yesterday', seenCount: 0.5 }),
          ],
          'p-1',
        ),
      ),
    ]);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ stored: 2 }));
    const rows = await database()
      .selectFrom('feed_items')
      .innerJoin('feeds', 'feeds.id', 'feed_items.feed_id')
      .select(['upstream_id', 'fingerprint', 'seen_count', 'first_seen_at', 'last_seen_at'])
      .where('feeds.project_id', '=', project)
      .execute();
    expect(rows.find((row) => row.upstream_id === good)).toEqual({
      upstream_id: good,
      fingerprint: 'kind-a',
      seen_count: 3,
      first_seen_at: new Date('2026-06-01T00:00:00.000Z'),
      last_seen_at: new Date('2026-06-01T00:10:00.000Z'),
    });
    expect(rows.find((row) => row.upstream_id === bad)).toEqual({
      upstream_id: bad,
      fingerprint: null,
      seen_count: null,
      first_seen_at: null,
      last_seen_at: null,
    });
  });

  test('links a sighting to its run as before when the project names no releases, and asks nothing', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    const fixed = await fixedRun(project, id, false);
    const { checks, asked } = fixChecks(shippedEverywhere);
    const source = feeder([ok(page([card(id, { seenAt: '2026-06-01T00:00:00.000Z' })], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 0 }));
    expect(asked).toEqual([]);
    expect(await keysOf(project)).toEqual([`cards:${id}`]);
    expect((await storedFor(project)).items.map((item) => item.run_id)).toEqual([fixed]);
    expect(await owedTo(id)).toEqual([]);
  });

  test('holds the cursor when a page asks too many questions, and moves on once the answers are known', async () => {
    const project = await oneFeed();
    const id = `s-${crypto.randomUUID()}`;
    await fixedRun(project, id);
    const { checks } = fixChecks(shippedEverywhere);
    const sightings = Array.from({ length: 21 }, (_, index) =>
      card(id, {
        seenCommit: index.toString(16).padStart(40, 'a'),
        version: new Date(Date.parse('2099-01-01T00:00:00.000Z') + index * 1000).toISOString(),
      }),
    );
    const source = feeder([ok(page(sightings, 'p-1'))]);
    const held = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(held).toEqual(ok({ feed: 'cards', pages: 0, stored: 0, started: 0, outcome: 'more' }));
    expect((await storedFor(project)).cursor).toMatchObject({ position: null, version: 1 });
    await due(project);
    const moved = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(moved).toMatchObject(ok({ pages: 1, stored: 21, started: 0 }));
  });
});

/**
 * Seeds the run that fixed a log incident: as a fixed card, under its own trigger key, its input carrying the incident's fingerprint.
 * @param project The project.
 * @param id The incident's upstream id.
 * @param key The run's trigger key.
 * @param fingerprint What stays the same across sightings of the incident.
 * @returns The run id.
 */
async function fixedIncident(
  project: ProjectId,
  id: string,
  key: string,
  fingerprint: string,
): Promise<RunId> {
  const run = await fixedRun(project, id);
  await database()
    .updateTable('runs')
    .set({
      trigger_key: key,
      input: jsonb({ trust: 'team', item: { upstreamId: id, fingerprint } }),
    })
    .where('id', '=', run)
    .execute();
  return run;
}

describe('pollFeed on an incident seen again after its quiet window', () => {
  test('judges a reopened incident by the retry that fixed its fingerprint when the first run failed', async () => {
    const project = await oneFeed();
    const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    const input = { trust: 'team', item: { upstreamId: `${kind}-1`, fingerprint: kind } };
    const fixed = await fixedRetry(project, `${kind}-1`, input);
    const { checks } = fixChecks(shippedEverywhere);
    const seen = { fingerprint: kind, seenAt: '2026-06-01T00:00:00.000Z' };
    const source = feeder([ok(page([card(`${kind}-2`, seen)], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    const recurrence = (await storedFor(project)).runs.find(
      (run) => run.trigger_key === `cards:${kind}-2:recurrence:1`,
    );
    expect(recurrence?.input).toMatchObject({ recurrenceOf: fixed });
  });

  test('judges a reopened incident by the newest run of its fingerprint, and counts its recurrence over that fingerprint', async () => {
    const project = await oneFeed();
    const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    await fixedIncident(project, `${kind}-1`, `cards:${kind}-1`, kind);
    const fixed = await fixedIncident(project, `${kind}-2`, `cards:${kind}-2:recurrence:1`, kind);
    const { checks } = fixChecks(shippedEverywhere);
    const seen = { fingerprint: kind, seenAt: '2026-06-01T00:00:00.000Z' };
    const source = feeder([ok(page([card(`${kind}-3`, seen)], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    expect(await keysOf(project)).toEqual([
      `cards:${kind}-1`,
      `cards:${kind}-2:recurrence:1`,
      `cards:${kind}-3:recurrence:2`,
    ]);
    const recurrence = (await storedFor(project)).runs.find(
      (run) => run.trigger_key === `cards:${kind}-3:recurrence:2`,
    );
    expect(recurrence?.input).toMatchObject({
      recurrenceOf: fixed,
      item: { upstreamId: `${kind}-3`, ...seen },
    });
  });

  test('tells the run that fixed its fingerprint, and starts no run, when the build seen lacks the fix', async () => {
    const project = await oneFeed();
    const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    const fixed = await fixedIncident(project, `${kind}-1`, `cards:${kind}-1`, kind);
    const { checks } = fixChecks(shippedEverywhere);
    const seen = { fingerprint: kind, seenCommit: older };
    const source = feeder([ok(page([card(`${kind}-2`, seen)], 'p-1'))]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 0 }));
    expect(await keysOf(project)).toEqual([`cards:${kind}-1`]);
    expect(await owedTo(`${kind}-1`)).toEqual([['tracker', true, fixed]]);
  });

  test.each(['error_flow_declined', 'error_flow_followed'])(
    'asks the card of an incident declined with %s once whether the decline still holds, and starts no run',
    async (code) => {
      const project = await oneFeed();
      const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      const declined = await seedRun(database(), project, `cards:${kind}-1`);
      await placeRun(database(), declined, 'running');
      await database()
        .updateTable('runs')
        .set({
          status: 'cancelled',
          finished_at: sql<Date>`now()`,
          failure: jsonb({ code, message: 'Edgar declined the card.' }),
          ticket: `${kind}-1`,
          settings: jsonb({ mode: 'feeder_team', feed: 'cards', tracker: 'tracker' }),
          input: jsonb({ trust: 'team', item: { upstreamId: `${kind}-1`, fingerprint: kind } }),
        })
        .where('id', '=', declined)
        .execute();
      const { checks, asked } = fixChecks(shippedEverywhere);
      const source = feeder([
        ok(
          page(
            [card(`${kind}-2`, { fingerprint: kind, seenAt: '2026-06-01T00:00:00.000Z' })],
            'p-1',
          ),
        ),
        ok(
          page(
            [card(`${kind}-3`, { fingerprint: kind, seenAt: '2026-06-02T00:00:00.000Z' })],
            'p-2',
          ),
        ),
      ]);
      const first = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
      await due(project);
      await pollFeed(database(), { ...options(source.feeder), fixes: checks });
      expect(first).toMatchObject(ok({ stored: 1, started: 0 }));
      expect(await keysOf(project)).toEqual([`cards:${kind}-1`]);
      expect(asked).toEqual([]);
      const owed = await database()
        .selectFrom('owed_writes')
        .select(['extension', 'slot', 'run_id'])
        .where('target', '=', `${kind}-1`)
        .execute();
      expect(owed).toEqual([
        { extension: 'tracker', slot: 'comment:declined-again', run_id: declined },
      ]);
    },
  );

  test('starts a plain run for a new incident id without a fingerprint, as before', async () => {
    const project = await oneFeed();
    const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    await fixedIncident(project, `${kind}-1`, `cards:${kind}-1`, kind);
    const { checks, asked } = fixChecks(shippedEverywhere);
    const source = feeder([
      ok(page([card(`${kind}-2`, { seenAt: '2026-06-01T00:00:00.000Z' })], 'p-1')),
    ]);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    expect(asked).toEqual([]);
    expect(await keysOf(project)).toEqual([`cards:${kind}-1`, `cards:${kind}-2`]);
  });
});

describe('pollFeed on a newer record of a finding a person closed upstream', () => {
  const finding = 'acme/api|GHSA-aaaa-bbbb-cccc|package.json';
  const note = 'We accept this: the parser only reads our own files.';

  /**
   * Keeps a person's delivered decision about a finding on the cards mount.
   * @param key The finding's stable key.
   * @returns Once it is kept.
   */
  async function decided(key: string): Promise<void> {
    await database()
      .insertInto('decisions')
      .values({
        extension: 'cards',
        finding: key,
        note,
        reason: 'accepted',
        decided_at: new Date('2026-11-20T10:00:00Z'),
        run_id: null,
      })
      .onConflict((conflict) => conflict.columns(['extension', 'finding']).doNothing())
      .execute();
  }

  /**
   * A fake feeder that may close findings.
   * @param pages The pages it answers.
   * @returns The feeder.
   */
  function closing(pages: readonly PollPage[]): Feeder {
    return { ...feeder(pages.map((each) => ok(each))).feeder, silence: async () => ok(undefined) };
  }

  /**
   * Reads the closes owed for an item.
   * @param id The item's upstream id.
   * @returns The dedupe keys and payloads.
   */
  async function closesOf(id: string) {
    return database()
      .selectFrom('outbox')
      .select(['dedupe_key', 'payload', 'run_id'])
      .where('subscriber', '=', 'silence')
      .where(sql<boolean>`payload->>'upstreamId' = ${id}`)
      .execute();
  }

  test('owes closing it again with the same words, instead of starting a run, when a decision covers every finding it holds', async () => {
    const project = await oneFeed();
    await decided(finding);
    const id = `n-${crypto.randomUUID()}`;
    const source = closing([page([card(id, { findings: [finding] })], 'p-1')]);
    const tally = await pollFeed(database(), options(source));
    expect(tally).toEqual(
      ok({ feed: 'cards', pages: 1, stored: 1, started: 0, outcome: 'caught_up', renewed: [id] }),
    );
    expect(await keysOf(project)).toEqual([]);
    const owed = await closesOf(id);
    expect(owed).toHaveLength(1);
    expect(owed).toMatchObject([
      {
        dedupe_key: `renew:cards:${id}:2099-01-01T00:00:00.000Z`,
        payload: { mount: 'cards', upstreamId: id, note, reason: 'accepted' },
        run_id: null,
      },
    ]);
  });

  test('starts a run as before when a finding it holds was never decided, or the mount cannot close findings', async () => {
    const project = await oneFeed();
    await decided(finding);
    const partly = `n-${crypto.randomUUID()}`;
    const unclosable = `n-${crypto.randomUUID()}`;
    const findings = [finding, 'acme/api|GHSA-dddd-eeee-ffff|package.json'];
    const first = closing([page([card(partly, { findings })], 'p-1')]);
    await pollFeed(database(), options(first));
    await due(project);
    const second = feeder([ok(page([card(unclosable, { findings: [finding] })], 'p-2'))]);
    await pollFeed(database(), options(second.feeder));
    expect(await keysOf(project)).toEqual([`cards:${partly}`, `cards:${unclosable}`].toSorted());
    expect([...(await closesOf(partly)), ...(await closesOf(unclosable))]).toEqual([]);
  });
});

/**
 * Ends every unfinished run of a project, as a run ends.
 * @param project The project.
 * @param status How they end.
 * @returns Once they ended.
 */
async function finish(
  project: ProjectId,
  status: 'succeeded' | 'failed' | 'cancelled',
): Promise<void> {
  const pending = await database()
    .selectFrom('runs')
    .select('id')
    .where('project_id', '=', project)
    .where('status', '=', 'pending')
    .execute();
  for (const run of pending) await placeRun(database(), runId.parse(run.id), 'running');
  await database()
    .updateTable('runs')
    .set({
      status,
      finished_at: sql<Date>`now()`,
      ...(status === 'failed' ? { failure: jsonb({ code: 'error_test_failed' }) } : {}),
    })
    .where('project_id', '=', project)
    .where('status', '=', 'running')
    .execute();
}

/**
 * Polls a project's feed once, due now, with one page.
 * @param project The project.
 * @param items The page's items.
 * @returns How many runs the tick started.
 */
async function pollOnce(project: ProjectId, items: readonly FeedItem[]): Promise<number> {
  await due(project);
  const tally = await pollFeed(
    database(),
    options(feeder([ok(page(items, crypto.randomUUID()))]).feeder),
  );
  return tally.ok ? (tally.value?.started ?? -1) : -1;
}

/**
 * Moves a project's pending runs to wait on a person, as a run that asked a question does.
 * @param project The project.
 * @returns Once moved.
 */
async function waitOnPerson(project: ProjectId): Promise<void> {
  const pending = await database()
    .selectFrom('runs')
    .select('id')
    .where('project_id', '=', project)
    .where('status', '=', 'pending')
    .execute();
  for (const run of pending) await placeRun(database(), runId.parse(run.id), 'waiting');
}

/**
 * Retries a project's newest run from a later stage, whose input is that stage's state with the run's input inside it, and leaves the retry as given.
 * @param project The project.
 * @param status How the retry stands.
 * @returns Once the retry stands so.
 */
async function retryLater(project: ProjectId, status: 'failed' | 'waiting'): Promise<void> {
  const ended = await database()
    .selectFrom('runs')
    .select(['id', 'ticket', 'input'])
    .where('project_id', '=', project)
    .orderBy('created_at', 'desc')
    .executeTakeFirstOrThrow();
  const retry = await seedRun(database(), project, `retry:${ended.id}:1:3`);
  await database()
    .updateTable('runs')
    .set({
      ticket: ended.ticket,
      retry_of: ended.id,
      retry_from_stage: 3,
      input: jsonb({ input: ended.input, plan: {} }),
    })
    .where('id', '=', retry)
    .execute();
  if (status === 'waiting') return placeRun(database(), retry, 'waiting');
  return finish(project, status);
}

/**
 * Reads a project's runs, oldest first, and the run each stored version of its cards went to.
 * @param project The project.
 * @returns The trigger key, status and input of each run, and each version's run by trigger key.
 */
async function familyOf(project: ProjectId) {
  const stored = await storedFor(project);
  const runs = await database()
    .selectFrom('runs')
    .select(['id', 'trigger_key', 'status', 'input'])
    .where('project_id', '=', project)
    .orderBy('created_at')
    .execute();
  const keyOf = new Map(runs.map((run) => [run.id, run.trigger_key]));
  return {
    runs: runs.map((run) => [run.trigger_key, run.status]),
    inputs: runs.map((run) => run.input),
    versions: stored.items.map((item) => [
      item.upstream_version,
      keyOf.get(item.run_id ?? '') ?? null,
    ]),
  };
}

/**
 * Names a new member as the person who asked for each of a project's runs.
 * @param project The project.
 * @returns The member's email.
 */
async function askedBy(project: ProjectId): Promise<string> {
  const email = `ana-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const member = await database()
    .insertInto('members')
    .values({ identity: crypto.randomUUID(), email, display_name: 'Ana' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .updateTable('runs')
    .set({ requested_by: member.id })
    .where('project_id', '=', project)
    .execute();
  return email;
}

const day = (n: number) => `2099-01-0${n}T00:00:00.000Z`;

const jsonTitle = '{"code":7,"message":"Disk is almost full"}';

/**
 * Puts back the text a run and its stored versions kept before EDGAR made JSON titles readable: the raw title, and the body without it.
 * @param project The project.
 * @param raw The raw title.
 * @param body The raw body.
 * @returns Once rewritten.
 */
async function storeRaw(project: ProjectId, raw: string, body: string): Promise<void> {
  await sql`UPDATE runs SET input = jsonb_set(jsonb_set(input, '{item,title}', to_jsonb(${raw}::text)), '{item,body}', to_jsonb(${body}::text)) WHERE project_id = ${project}`.execute(
    database(),
  );
  await sql`UPDATE feed_items SET title = ${raw}, body = ${body} WHERE feed_id IN (SELECT id FROM feeds WHERE project_id = ${project})`.execute(
    database(),
  );
}

describe('pollFeed on a card whose title EDGAR made readable since its run', () => {
  test('starts nothing for a version whose run stored the raw JSON title, and starts the next run once a person edits the title', async () => {
    const project = await oneFeed();
    const titled = (version: string, title: string) =>
      card('c-1', { version, title: untrusted(title) });
    await pollOnce(project, [titled(day(1), jsonTitle)]);
    await finish(project, 'failed');
    await storeRaw(project, jsonTitle, 'Please fix it.');
    expect(await pollOnce(project, [{ ...titled(day(2), jsonTitle), labels: ['done'] }])).toBe(0);
    expect(await pollOnce(project, [titled(day(3), '{"message":"Another problem"}')])).toBe(1);
  });

  test('starts no batch for a carried finding whose stored version kept the raw JSON title', async () => {
    const project = await oneFeed({ batch: { max: 2, wait_minutes: 15 } });
    const finding = (version: string) =>
      card('d-1', { version, batch: 'dependencies', title: untrusted(jsonTitle) });
    await pollOnce(project, [finding(day(1))]);
    await finish(project, 'succeeded');
    await storeRaw(project, jsonTitle, 'Please fix it.');
    expect(await pollOnce(project, [finding(day(2))])).toBe(0);
  });
});

describe('pollFeed on a card whose run finished', () => {
  test('starts the next run of a card reopened after its run ended, numbered after the first', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'succeeded');
    await pollOnce(project, [card('c-1', { state: 'closed', version: day(2) })]);
    expect(await pollOnce(project, [card('c-1', { version: day(3) })])).toBe(1);
    const family = await familyOf(project);
    expect(family.runs).toEqual([
      ['cards:c-1', 'succeeded'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
    expect(family.versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), null],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
    expect(family.inputs[1]).not.toHaveProperty('recurrenceOf');
  });

  test('starts the next run of a card whose text was edited after its run failed', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'failed');
    const edited = card('c-1', { version: day(2), body: untrusted('Please fix the footer too.') });
    expect(await pollOnce(project, [edited])).toBe(1);
    expect((await familyOf(project)).runs).toEqual([
      ['cards:c-1', 'failed'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
  });

  test('starts the next run of a card handed to a person and back to Edgar after its run was cancelled', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
    await finish(project, 'cancelled');
    expect(await pollOnce(project, [card('c-1', { version: day(2) })])).toBe(0);
    expect(await pollOnce(project, [card('c-1', { assignedToEdgar: true, version: day(3) })])).toBe(
      1,
    );
    expect((await familyOf(project)).versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), 'cards:c-1'],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
  });

  test.each(['cancelled', 'succeeded'] as const)(
    'starts the next run of a card a person handed back to Edgar after its %s run ended, though the mount never read the card while the person held it',
    async (ended) => {
      const project = await oneFeed();
      await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
      await finish(project, ended);
      const back = card('c-1', { assignedToEdgar: true, version: day(2), handedAt: day(2) });
      expect(await pollOnce(project, [back])).toBe(1);
      expect((await familyOf(project)).runs).toEqual([
        ['cards:c-1', ended],
        ['cards:c-1:recurrence:1', 'pending'],
      ]);
    },
  );

  test('starts nothing for a card handed to Edgar after its run ended and then to a person, read while the person holds it', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
    await finish(project, 'succeeded');
    const held = card('c-1', {
      version: day(2),
      handedAt: day(2),
      assigneeEmail: 'bo@example.com',
    });
    expect(await pollOnce(project, [held])).toBe(0);
    expect((await familyOf(project)).runs).toEqual([['cards:c-1', 'succeeded']]);
  });

  test('starts nothing for a later version of a card a person handed to Edgar before its run ended', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
    await finish(project, 'succeeded');
    const later = card('c-1', {
      assignedToEdgar: true,
      version: day(2),
      handedAt: '2020-01-01T00:00:00.000Z',
    });
    expect(await pollOnce(project, [later])).toBe(0);
    expect((await familyOf(project)).runs).toEqual([['cards:c-1', 'succeeded']]);
  });

  test('starts nothing for a later version of a card its run handed to the person who asked and got back while it worked, once that run ended', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
    const ana = await askedBy(project);
    await pollOnce(project, [card('c-1', { version: day(2), assigneeEmail: ana.toUpperCase() })]);
    await pollOnce(project, [card('c-1', { assignedToEdgar: true, version: day(3) })]);
    await finish(project, 'succeeded');
    const later = card('c-1', { assignedToEdgar: true, version: day(4), labels: ['testing'] });
    expect(await pollOnce(project, [later])).toBe(0);
    expect((await familyOf(project)).runs).toEqual([['cards:c-1', 'succeeded']]);
  });

  test.each([
    ['a take that ended the waiting run', 'cancelled'],
    ['a take while the run worked, on a mount that reads the cards by label', 'succeeded'],
  ] as const)(
    'starts the next run of a card handed back to Edgar after %s',
    async (_case, ended) => {
      const project = await oneFeed();
      await pollOnce(project, [card('c-1', { assignedToEdgar: true })]);
      await askedBy(project);
      await pollOnce(project, [card('c-1', { version: day(2), assigneeEmail: 'bo@example.com' })]);
      await finish(project, ended);
      const back = card('c-1', { assignedToEdgar: true, version: day(3) });
      expect(await pollOnce(project, [back])).toBe(1);
      expect((await familyOf(project)).runs).toEqual([
        ['cards:c-1', ended],
        ['cards:c-1:recurrence:1', 'pending'],
      ]);
    },
  );

  test('starts the next run of a card closed while its run worked, which ended it, and reopened', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await pollOnce(project, [card('c-1', { state: 'closed', version: day(2) })]);
    expect(await pollOnce(project, [card('c-1', { version: day(3) })])).toBe(1);
    expect((await familyOf(project)).runs).toEqual([
      ['cards:c-1', 'cancelled'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
  });

  test('starts nothing for a new version that changes neither text, state nor assignee, such as a label Edgar set, and links it to the finished run', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'succeeded');
    expect(await pollOnce(project, [card('c-1', { version: day(2), labels: ['done'] })])).toBe(0);
    const family = await familyOf(project);
    expect(family.runs).toEqual([['cards:c-1', 'succeeded']]);
    expect(family.versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), 'cards:c-1'],
    ]);
  });

  test('starts nothing for a version that changes no text after a retry from a later stage failed, and starts the next run once the text is edited', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'failed');
    await retryLater(project, 'failed');
    expect(await pollOnce(project, [card('c-1', { version: day(2), labels: ['done'] })])).toBe(0);
    const retried = (await familyOf(project)).runs[1]?.[0];
    const edited = card('c-1', { version: day(3), body: untrusted('Please fix the footer too.') });
    expect(await pollOnce(project, [edited])).toBe(1);
    expect((await familyOf(project)).versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), retried ?? null],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
  });

  test('starts nothing for a repeated poll while the next run is live, and links each new version to it', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'succeeded');
    const edited = card('c-1', { version: day(2), body: untrusted('Please fix the footer too.') });
    await pollOnce(project, [edited]);
    const later = { ...edited, version: day(3), title: untrusted('Fix the footer') };
    expect(await pollOnce(project, [edited, later])).toBe(0);
    const family = await familyOf(project);
    expect(family.runs).toEqual([
      ['cards:c-1', 'succeeded'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
    expect(family.versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), 'cards:c-1:recurrence:1'],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
  });

  test('cancels the next run of a card closed upstream again', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await finish(project, 'succeeded');
    await pollOnce(project, [card('c-1', { version: day(2), title: untrusted('Fix the footer') })]);
    await pollOnce(project, [card('c-1', { state: 'closed', version: day(3) })]);
    expect((await familyOf(project)).runs).toEqual([
      ['cards:c-1', 'succeeded'],
      ['cards:c-1:recurrence:1', 'cancelled'],
    ]);
  });
});

describe('pollFeed on an item that names its request', () => {
  test('starts the next run once the newest ended only for a new request, whatever else the version changed', async () => {
    const project = await oneFeed();
    expect(await pollOnce(project, [card('c-1', { request: 'head-a' })])).toBe(1);
    await finish(project, 'succeeded');
    const edited = card('c-1', {
      version: day(2),
      request: 'head-a',
      title: untrusted('Fix the footer'),
    });
    expect(await pollOnce(project, [edited])).toBe(0);
    expect(await pollOnce(project, [card('c-1', { version: day(3), request: 'head-b' })])).toBe(1);
    const family = await familyOf(project);
    expect(family.runs).toEqual([
      ['cards:c-1', 'succeeded'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
    expect(family.versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), 'cards:c-1'],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
    expect(family.inputs).toMatchObject([
      { item: { request: 'head-a' } },
      { item: { request: 'head-b' } },
    ]);
  });

  test('leaves a new request unstored while the run is going, so a later poll starts it once the run ended', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { request: 'head-a' })]);
    const asked = card('c-1', { version: day(2), request: 'comment:7' });
    expect([await pollOnce(project, [asked]), await pollOnce(project, [asked])]).toEqual([0, 0]);
    expect((await familyOf(project)).versions).toEqual([[day(1), 'cards:c-1']]);
    await finish(project, 'succeeded');
    expect(await pollOnce(project, [asked])).toBe(1);
    expect((await familyOf(project)).versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(2), 'cards:c-1:recurrence:1'],
    ]);
  });

  test('ends a run that waits on a person when a new request comes, and starts the next run with it', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { request: 'head-a' })]);
    await waitOnPerson(project);
    expect(await pollOnce(project, [card('c-1', { version: day(2), request: 'head-a' })])).toBe(0);
    expect((await familyOf(project)).runs).toEqual([['cards:c-1', 'waiting']]);
    expect(await pollOnce(project, [card('c-1', { version: day(3), request: 'head-b' })])).toBe(1);
    const family = await familyOf(project);
    expect(family.runs).toEqual([
      ['cards:c-1', 'cancelled'],
      ['cards:c-1:recurrence:1', 'pending'],
    ]);
    expect(family.versions).toEqual([
      [day(1), 'cards:c-1'],
      [day(3), 'cards:c-1:recurrence:1'],
    ]);
    const ended = await database()
      .selectFrom('step_events')
      .select('data')
      .where('type', '=', 'run_cancelled')
      .where('run_id', 'in', (runs) =>
        runs.selectFrom('runs').select('id').where('project_id', '=', project),
      )
      .executeTakeFirst();
    expect(ended?.data).toMatchObject({ reason: 'Superseded by a new request.' });
  });

  test('leaves a retry from a later stage that waits on a person alone for a version with the request it works on', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { request: 'head-a' })]);
    await finish(project, 'failed');
    await retryLater(project, 'waiting');
    expect(await pollOnce(project, [card('c-1', { version: day(2), request: 'head-a' })])).toBe(0);
    expect((await familyOf(project)).runs.map(([, status]) => status)).toEqual([
      'failed',
      'waiting',
    ]);
  });

  test('starts nothing for the request a failed retry from a later stage worked on', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { request: 'head-a' })]);
    await finish(project, 'failed');
    await retryLater(project, 'failed');
    expect(await pollOnce(project, [card('c-1', { version: day(2), request: 'head-a' })])).toBe(0);
    expect((await familyOf(project)).runs).toHaveLength(2);
  });

  test('leaves a run that waits on a person alone for a version of its card without a request', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1')]);
    await waitOnPerson(project);
    const edited = card('c-1', { version: day(2), body: untrusted('Please fix the footer too.') });
    expect(await pollOnce(project, [edited])).toBe(0);
    expect((await familyOf(project)).runs).toEqual([['cards:c-1', 'waiting']]);
  });

  test('still stores a version without a request and links it to the live run, beside one that waits', async () => {
    const project = await oneFeed();
    await pollOnce(project, [card('c-1', { request: 'head-a' }), card('c-2')]);
    const later = [
      card('c-1', { version: day(2), request: 'head-b' }),
      card('c-2', { version: day(2), body: untrusted('Please fix the footer too.') }),
    ];
    expect(await pollOnce(project, later)).toBe(0);
    const { items, runs } = await storedFor(project);
    const keyOf = new Map(runs.map((run) => [run.id, run.trigger_key]));
    expect(runs.map((run) => run.trigger_key)).toEqual(['cards:c-1', 'cards:c-2']);
    expect(
      items.map((item) => [item.upstream_id, item.upstream_version, keyOf.get(item.run_id ?? '')]),
    ).toEqual([
      ['c-1', day(1), 'cards:c-1'],
      ['c-2', day(1), 'cards:c-2'],
      ['c-2', day(2), 'cards:c-2'],
    ]);
    expect(runs[1]?.input).not.toHaveProperty('item.request');
  });
});

describe('pollFeed on an item that answers requests, on a tracker of another mount', () => {
  /** The cards the board holds, by short key, and the id each is written to by. */
  const held = new Map([
    ['ACME-12', 'board-card-12'],
    ['ACME-34', 'board-card-34'],
    ['ACME-56', 'board-card-56'],
    ['ACME-7', 'board-card-7'],
  ]);

  /**
   * Builds the card names of a board whose prefix is ACME, finding the cards it holds by their key.
   * @param fails What fails to read: the board's key prefixes, or the card a key names.
   * @param fails.keys Whether the key prefixes fail to read.
   * @param fails.cards The keys whose cards fail to read.
   * @returns The card names, and the keys the board was asked for.
   */
  function boardNames(fails: { readonly keys?: boolean; readonly cards?: readonly string[] } = {}) {
    const asked: string[] = [];
    const board = {
      keyPrefixes: async () => (fails.keys === true ? err(unavailable) : ok(['ACME'])),
      cardOf: async (key: string) => {
        asked.push(key);
        if (fails.cards?.includes(key) === true) return err(unavailable);
        const id = held.get(key);
        const url = `https://board.example/${key}`;
        return ok(id === undefined ? undefined : { id: upstreamId.parse(id), key, url });
      },
    };
    return { names: cardNamesOf(new Map([['board', board]])), asked };
  }

  /**
   * Polls a project's feed once over the given items, with the board's card names.
   * @param project The project.
   * @param items The items.
   * @param names The board's card names.
   * @returns How many runs it started.
   */
  async function pollKnown(
    project: ProjectId,
    items: readonly FeedItem[],
    names: CardNames = boardNames().names,
  ): Promise<number> {
    await due(project);
    const source = feeder([ok(page(items, crypto.randomUUID()))]).feeder;
    const tally = await pollFeed(database(), { ...options(source), cardNames: names });
    return tally.ok ? (tally.value?.started ?? -1) : -1;
  }

  /**
   * Builds the readers late filing asks of the board, as a tick builds them.
   * @param names The board's card names.
   * @returns The readers.
   */
  function lateReaders(names: CardNames) {
    return readersOf({
      cardNames: names,
      signal: new AbortController().signal,
      timeoutSeconds: 30,
    });
  }

  /**
   * Reads what a project's runs keep of their card: whether their item named it, its key and link, and whether it waits to be named or filed.
   * @param project The project.
   * @returns Each run's trigger key and those settings.
   */
  async function namedOf(project: ProjectId) {
    const runs = await database()
      .selectFrom('runs')
      .select(['trigger_key', 'settings'])
      .where('project_id', '=', project)
      .orderBy('trigger_key')
      .execute();
    const Kept = z.object({
      named: z.boolean().optional(),
      filed: z.object({ key: z.string(), url: z.string() }).optional(),
      held: z.boolean().optional(),
    });
    return runs.map((run) => [run.trigger_key, Kept.parse(run.settings)]);
  }

  /**
   * Reads the cards a project's runs write to and the cards their filings name.
   * @param project The project.
   * @returns Each run's trigger key and card, and each owed filing's target and run's trigger key.
   */
  async function cardsOf(project: ProjectId) {
    const runs = await database()
      .selectFrom('runs')
      .select(['id', 'trigger_key', sql<string | null>`settings->>'card'`.as('card')])
      .where('project_id', '=', project)
      .orderBy('trigger_key')
      .execute();
    const keyOf = new Map(runs.map((run) => [run.id, run.trigger_key]));
    const filed = await database()
      .selectFrom('owed_writes')
      .select(['target', 'run_id'])
      .where('slot', '=', 'file')
      .where(
        'run_id',
        'in',
        runs.map((run) => run.id),
      )
      .orderBy('target')
      .execute();
    return {
      runs: runs.map((run) => [run.trigger_key, run.card]),
      filed: filed.map((row) => [row.target, keyOf.get(row.run_id ?? '') ?? null]),
    };
  }

  test("files one card for every run of the item, so a second request uses the card the first filed and owes its filing again for the new run's key", async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    expect(await pollKnown(project, [card('c-1', { request: 'head-a' })])).toBe(1);
    await finish(project, 'succeeded');
    expect(await pollKnown(project, [card('c-1', { version: day(2), request: 'head-b' })])).toBe(1);
    const id = cardIdOf(`${project}:cards:c-1`);
    expect(await cardsOf(project)).toEqual({
      runs: [
        ['cards:c-1', id],
        ['cards:c-1:recurrence:1', id],
      ],
      filed: [[id, 'cards:c-1:recurrence:1']],
    });
    const recorded = await database()
      .selectFrom('filed_cards')
      .select('card')
      .where('tracker', '=', 'board')
      .where('card', 'in', [id, cardIdOf(`${project}:cards:c-1:recurrence:1`)])
      .execute();
    expect(recorded).toEqual([{ card: id }]);
  });

  test('writes by its id to the card the item names by a key in its title, branch or text, each key asked once, and files one for a key the board has no card of or of no prefix it declares', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const items = [
      card('c-1', { request: 'head-a', title: untrusted('Fix the footer (ACME-12)') }),
      card('c-2', { request: 'head-a', branch: 'jo/acme-34-footer' }),
      card('c-3', { request: 'head-a', body: untrusted('Part of ACME-56.') }),
      card('c-4', { request: 'head-a', title: untrusted('Fix OTHER-9') }),
      card('c-5', { request: 'head-a', title: untrusted('Fix ACME-99') }),
      card('c-6', { request: 'head-a', title: untrusted('Again ACME-12') }),
    ];
    const { names, asked } = boardNames();
    expect(await pollKnown(project, items, names)).toBe(6);
    expect(asked.toSorted()).toEqual(['ACME-12', 'ACME-34', 'ACME-56', 'ACME-99']);
    const other = cardIdOf(`${project}:cards:c-4`);
    const missing = cardIdOf(`${project}:cards:c-5`);
    const cards = await cardsOf(project);
    expect(cards.runs).toEqual([
      ['cards:c-1', 'board-card-12'],
      ['cards:c-2', 'board-card-34'],
      ['cards:c-3', 'board-card-56'],
      ['cards:c-4', other],
      ['cards:c-5', missing],
      ['cards:c-6', 'board-card-12'],
    ]);
    const filed = [
      [other, 'cards:c-4'],
      [missing, 'cards:c-5'],
    ];
    const order = (left: readonly unknown[], right: readonly unknown[]) =>
      String(left).localeCompare(String(right));
    expect(cards.filed.toSorted(order)).toEqual(filed.toSorted(order));
    const url = 'https://board.example/ACME-12';
    expect((await namedOf(project))[0]).toEqual([
      'cards:c-1',
      { named: true, filed: { key: 'ACME-12', url } },
    ]);
    const filedRuns = await database()
      .selectFrom('runs')
      .select('trigger_key')
      .where('project_id', '=', project)
      .where((where) =>
        where.or([filedCard('board', 'board-card-12'), filedCard('board', missing)]),
      )
      .execute();
    expect(filedRuns).toEqual([{ trigger_key: 'cards:c-5' }]);
  });

  test("names the card an item names on the tracker of the project's feed it routes to, whatever the tracker of the feed the tick claimed", async () => {
    const shared = await sharedFeeds(['none', 'board']);
    const [one, two] = shared.slugs;
    await due(shared.first);
    await due(shared.second);
    const author = { id: 'author-two', email: 'two@example.com' };
    const id = `c-${crypto.randomUUID()}`;
    const item = card(id, {
      labels: [two],
      author,
      request: 'head-a',
      title: untrusted('ACME-12'),
    });
    const access = {
      grants: [{ email: 'two@example.com', role: 'operator', project: two }],
      bots: ['edgar@example.com'],
    };
    const source = feeder([ok(page([item], 'p-1'))]).feeder;
    const routes = routesFor(shared, one);
    const tick = { ...options(source), access, routes, cardNames: boardNames().names };
    await pollFeed(database(), tick);
    expect((await cardsOf(shared.second)).runs).toEqual([[`cards:${id}`, 'board-card-12']]);
  });

  test('changes nothing for a review feeder that writes back to its own mount: no card, none filed, none waited for', async () => {
    const project = await oneFeed({ tracker: 'cards', trust: 'team' });
    const item = card('c-1', { request: 'head-a', title: untrusted('ACME-12') });
    expect(await pollKnown(project, [item])).toBe(1);
    expect(await cardsOf(project)).toEqual({ runs: [['cards:c-1', null]], filed: [] });
    expect(await namedOf(project)).toEqual([['cards:c-1', {}]]);
  });

  test('asks the tracker only about items that answer a request and wake a run, never about a closed item, one with an empty request, or one that answers none', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const items = [
      card('c-1', { request: 'head-a', title: untrusted('ACME-12'), state: 'closed' }),
      card('c-2', { request: '', title: untrusted('ACME-34') }),
      card('c-3', { title: untrusted('ACME-56') }),
    ];
    const { names, asked } = boardNames();
    await pollKnown(project, items, names);
    expect(asked).toEqual([]);
  });

  test('asks the tracker about a card once an hour, and keeps the card a review named for every later review of its item, whatever its text names then', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const { names, asked } = boardNames();
    const first = card('c-1', { request: 'head-a', title: untrusted('Fix ACME-12') });
    expect(await pollKnown(project, [first], names)).toBe(1);
    await finish(project, 'succeeded');
    const again = card('c-1', {
      version: day(2),
      request: 'head-b',
      title: untrusted('Fix ACME-12'),
    });
    expect(await pollKnown(project, [again], names)).toBe(1);
    await finish(project, 'succeeded');
    const renamed = card('c-1', {
      version: day(3),
      request: 'head-c',
      title: untrusted('ACME-34'),
    });
    expect(await pollKnown(project, [renamed], names)).toBe(1);
    expect(asked).toEqual(['ACME-12', 'ACME-34']);
    expect((await cardsOf(project)).runs).toEqual([
      ['cards:c-1', 'board-card-12'],
      ['cards:c-1:recurrence:1', 'board-card-12'],
      ['cards:c-1:recurrence:2', 'board-card-12'],
    ]);
  });

  test("counts only the cards it asks the tracker toward a tick's 20, so runs past it get their card on the next tick from the hour's answers", async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const numbers = Array.from({ length: 25 }, (_, index) => index + 200);
    const items = numbers.map((number) =>
      card(`c-${number}`, { request: 'head-a', title: untrusted(`ACME-${number}`) }),
    );
    const { names, asked } = boardNames();
    expect(await pollKnown(project, items, names)).toBe(25);
    expect(asked).toHaveLength(20);
    await pollKnown(project, items, names);
    expect(asked).toHaveLength(25);
    expect(new Set(asked).size).toBe(25);
    const held = (await cardsOf(project)).runs.filter(([, id]) => id === null);
    expect(held).toEqual([]);
  });

  test('asks one tracker about at most 20 cards a tick, and leaves the runs of the rest with no card for a later tick', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const numbers = Array.from({ length: 22 }, (_, index) => index + 100);
    const items = numbers.map((number) =>
      card(`c-${number}`, { request: 'head-a', title: untrusted(`ACME-${number}`) }),
    );
    const { names, asked } = boardNames();
    expect(await pollKnown(project, items, names)).toBe(22);
    expect(asked).toHaveLength(20);
    const runs = (await cardsOf(project)).runs.filter(([, id]) => id === null);
    expect(runs).toHaveLength(2);
  });

  test("reads by id on the board's next poll the card a run names, as a card it filed", async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    await pollKnown(project, [card('c-1', { request: 'head-a', title: untrusted('ACME-12') })]);
    const watched = await watchedCards(database(), 'board');
    expect(watched.ok && watched.value.includes(upstreamId.parse('board-card-12'))).toBe(true);
    expect(watched.ok && watched.value.includes(upstreamId.parse('ACME-12'))).toBe(false);
  });

  test('starts a run with no card and files none when the card its item names could not be read, asking once a tick, and names it by its id once a later tick reads it', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const { names: failing, asked } = boardNames({ cards: ['ACME-12'] });
    const items = [card('c-1', { request: 'head-a', title: untrusted('ACME-12') })];
    expect(await pollKnown(project, items, failing)).toBe(1);
    expect(asked).toEqual(['ACME-12']);
    expect(await cardsOf(project)).toEqual({ runs: [['cards:c-1', null]], filed: [] });
    expect(await namedOf(project)).toEqual([['cards:c-1', { held: true }]]);
    const kinds = options(feeder([]).feeder).kinds;
    const failed = lateReaders(failing);
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds, failed)).toEqual(ok(0));
    const reader = lateReaders(boardNames().names);
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds, reader)).toEqual(ok(1));
    expect(await cardsOf(project)).toEqual({ runs: [['cards:c-1', 'board-card-12']], filed: [] });
    const url = 'https://board.example/ACME-12';
    expect(await namedOf(project)).toEqual([
      ['cards:c-1', { named: true, filed: { key: 'ACME-12', url } }],
    ]);
  });

  test("starts every run of an item that answers requests with no card while the board's key prefixes could not be read, so none files a card its item may name, and gives each its card once they are read", async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    const items = [
      card('c-1', { request: 'head-a', branch: 'acme-34-footer' }),
      card('c-2', { request: 'head-a', title: untrusted('Fix the footer') }),
    ];
    expect(await pollKnown(project, items, boardNames({ keys: true }).names)).toBe(2);
    expect(await cardsOf(project)).toEqual({
      runs: [
        ['cards:c-1', null],
        ['cards:c-2', null],
      ],
      filed: [],
    });
    const kinds = options(feeder([]).feeder).kinds;
    const reader = lateReaders(boardNames().names);
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds, reader)).toEqual(ok(2));
    const id = cardIdOf(`${project}:cards:c-2`);
    expect(await cardsOf(project)).toEqual({
      runs: [
        ['cards:c-1', 'board-card-34'],
        ['cards:c-2', id],
      ],
      filed: [[id, 'cards:c-2']],
    });
  });

  test('files a card for an item that answers no request whatever key its text names, on a card of its own run', async () => {
    const project = await oneFeed({ tracker: 'board', trust: 'team' });
    expect(await pollKnown(project, [card('c-1', { title: untrusted('ACME-12') })])).toBe(1);
    const id = cardIdOf(`${project}:cards:c-1`);
    expect(await cardsOf(project)).toEqual({
      runs: [['cards:c-1', id]],
      filed: [[id, 'cards:c-1']],
    });
  });

  test('files an open run of the item late on the card its earlier runs filed, or by its id the card its text names, once the feed names the tracker', async () => {
    const project = await oneFeed({ trust: 'team' });
    await pollKnown(project, [card('c-1', { request: 'head-a' })]);
    await finish(project, 'succeeded');
    await pollKnown(project, [
      card('c-1', { version: day(2), request: 'head-b' }),
      card('c-2', { request: 'head-a', body: untrusted('Closes ACME-7.') }),
    ]);
    await sql`UPDATE feeds SET settings = settings || ${jsonb({ tracker: 'board' })} WHERE project_id = ${project}`.execute(
      database(),
    );
    const kinds = options(feeder([]).feeder).kinds;
    const reader = lateReaders(boardNames().names);
    expect(await fileOpenRuns(database(), { extension: 'cards' }, kinds, reader)).toEqual(ok(2));
    const id = cardIdOf(`${project}:cards:c-1`);
    expect(await cardsOf(project)).toEqual({
      runs: [
        ['cards:c-1', null],
        ['cards:c-1:recurrence:1', id],
        ['cards:c-2', 'board-card-7'],
      ],
      filed: [[id, 'cards:c-1:recurrence:1']],
    });
  });
});

describe('pollFeed on a card whose declined run was purged', () => {
  /**
   * Ends a project's first run declined, then adds a retry of it declined as well, and dates the first 100 days back and the retry 10 days back.
   * @param project The project.
   * @param stage The stage the retry starts from; a later stage keeps the stage's own state as input.
   * @returns Nothing once both are in place.
   */
  async function declinedTwice(project: ProjectId, stage: 0 | 3): Promise<void> {
    const first = await database()
      .selectFrom('runs')
      .select(['id', 'ticket', 'input'])
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    await placeRun(database(), runId.parse(first.id), 'running');
    const declined = {
      status: 'cancelled',
      finished_at: sql<Date>`now()`,
      failure: jsonb({ code: 'error_flow_declined', message: 'r' }),
    } as const;
    await database().updateTable('runs').set(declined).where('id', '=', first.id).execute();
    const retry = await seedRun(database(), project, `retry:${first.id}:1:${stage}`);
    const input = stage === 0 ? first.input : { input: first.input, plan: {} };
    await database()
      .updateTable('runs')
      .set({
        ticket: first.ticket,
        retry_of: first.id,
        retry_from_stage: stage,
        input: jsonb(input),
      })
      .where('id', '=', retry)
      .execute();
    await placeRun(database(), retry, 'running');
    await database().updateTable('runs').set(declined).where('id', '=', retry).execute();
    await sql`UPDATE runs SET created_at = now() - interval '10 days', finished_at = now() - interval '10 days' WHERE id = ${retry}`.execute(
      database(),
    );
    await sql`UPDATE runs SET created_at = now() - interval '100 days', finished_at = now() - interval '100 days' WHERE id = ${first.id}`.execute(
      database(),
    );
    await sql`SELECT purge_finished_runs(now() - interval '90 days', 500)`.execute(database());
  }

  test.each([0, 3] as const)(
    'keeps the decline of a retry from stage %d once retention purged the run it retried, for a sighting',
    async (stage) => {
      const project = await oneFeed();
      const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      const sighting = (n: number) =>
        card(`${kind}-${n}`, {
          fingerprint: kind,
          seenAt: `2099-0${n}-01T00:00:00.000Z`,
          version: `2099-0${n}-01T00:00:00.000Z`,
        });
      const source = feeder([ok(page([sighting(1)], 'p-1')), ok(page([sighting(2)], 'p-2'))]);
      const { checks } = fixChecks(shippedEverywhere);
      await pollFeed(database(), { ...options(source.feeder), fixes: checks });
      await declinedTwice(project, stage);
      await due(project);
      const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
      expect(tally).toMatchObject(ok({ started: 0 }));
    },
  );

  test('keeps the decline of a retry once retention purged the run it retried, for a new version of the same card', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(page([card('c-1')], 'p-1')),
      ok(page([card('c-1', { version: day(2) })], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await declinedTwice(project, 0);
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 0 }));
  });

  test('starts a card again when its only runs were all purged', async () => {
    const project = await oneFeed();
    const source = feeder([
      ok(page([card('c-2')], 'p-1')),
      ok(
        page(
          [card('c-2', { version: day(2), body: untrusted('Now it also fails on save.') })],
          'p-2',
        ),
      ),
    ]);
    await pollFeed(database(), options(source.feeder));
    await declinedTwice(project, 0);
    await sql`UPDATE runs SET created_at = now() - interval '100 days', finished_at = now() - interval '100 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await sql`SELECT purge_finished_runs(now() - interval '90 days', 500)`.execute(database());
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 1 }));
  });
});

describe('pollFeed on a scanner finding whose run ended', () => {
  const batch = { max: 2, wait_minutes: 15 };
  const open = (id: string, overrides: Partial<FeedItem> = {}): FeedItem =>
    card(id, { author: { id: 'finding:aikido', email: undefined }, ...overrides });
  async function end(
    project: ProjectId,
    code: string | null,
    status: 'cancelled' | 'failed' | 'succeeded' = 'cancelled',
  ) {
    const row = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .orderBy('created_at')
      .executeTakeFirstOrThrow();
    const id = runId.parse(row.id);
    await placeRun(database(), id, 'running');
    await database()
      .updateTable('runs')
      .set({
        status,
        finished_at: sql<Date>`now()`,
        ...(code === null ? {} : { failure: jsonb({ code, message: 'x' }) }),
      })
      .where('id', '=', row.id)
      .execute();
  }
  async function endNewest(project: ProjectId) {
    const row = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .orderBy('created_at', 'desc')
      .executeTakeFirstOrThrow();
    await placeRun(database(), runId.parse(row.id), 'running');
    await database()
      .updateTable('runs')
      .set({
        status: 'cancelled',
        finished_at: sql<Date>`now()`,
        failure: jsonb({ code: 'error_flow_declined', message: 'x' }),
      })
      .where('id', '=', row.id)
      .execute();
  }
  const changed = {
    version: '2099-02-02T00:00:00.000Z',
    title: untrusted('critical open_source: lodash'),
    body: untrusted('severity critical, patched 4.17.99, now with a public exploit'),
  };

  for (const [name, b] of [
    ['alone', undefined],
    ['batched', batch],
  ] as const)
    for (const [code, status] of [
      ['error_flow_declined', 'cancelled'],
      ['error_runtime_unexpected', 'failed'],
      [null, 'succeeded'],
    ] as const)
      test(`${name}: after ${status} (${code}), a finding whose facts changed starts a run`, async () => {
        const project = await oneFeed({
          trust: 'team',
          ...(b === undefined ? {} : { batch: b }),
        } as Partial<FeederEntry>);
        const kind = b === undefined ? {} : { batch: 'dependencies' };
        const id = `f-${crypto.randomUUID().slice(0, 8)}`;
        const source = feeder([
          ok(page([open(id, kind)], 'p-1')),
          ok(page([open(id, { ...kind, ...changed })], 'p-2')),
        ]);
        await pollFeed(database(), options(source.feeder));
        await end(project, code, status);
        await due(project);
        const tally = await pollFeed(database(), options(source.feeder));
        expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
      });

  for (const [name, b] of [
    ['alone', undefined],
    ['batched', batch],
  ] as const)
    test(`${name}: a declined finding closed upstream and open again starts a run`, async () => {
      const project = await oneFeed({
        trust: 'team',
        ...(b === undefined ? {} : { batch: b }),
      } as Partial<FeederEntry>);
      const kind = b === undefined ? {} : { batch: 'dependencies' };
      const id = `g-${crypto.randomUUID().slice(0, 8)}`;
      const source = feeder([
        ok(page([open(id, kind)], 'p-1')),
        ok(
          page(
            [open(id, { ...kind, state: 'closed', version: '2099-02-01T00:00:00.000Z' })],
            'p-2',
          ),
        ),
        ok(page([open(id, { ...kind, version: '2099-02-03T00:00:00.000Z' })], 'p-3')),
      ]);
      await pollFeed(database(), options(source.feeder));
      await end(project, 'error_flow_declined');
      await due(project);
      await pollFeed(database(), options(source.feeder));
      await due(project);
      const tally = await pollFeed(database(), options(source.feeder));
      expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
    });

  test('alone: a declined finding with the same facts starts a run after 30 days', async () => {
    const project = await oneFeed({ trust: 'team' } as Partial<FeederEntry>);
    const id = `h-${crypto.randomUUID().slice(0, 8)}`;
    const source = feeder([
      ok(page([open(id)], 'p-1')),
      ok(page([open(id, { version: '2099-03-05T00:00:00.000Z' })], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await end(project, 'error_flow_declined');
    await sql`UPDATE runs SET created_at = now() - interval '45 days', finished_at = now() - interval '45 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    const tally = await pollFeed(database(), options(source.feeder));
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
  });
  test('fingerprinted: a declined incident whose facts changed, 45 days later, starts a run', async () => {
    const project = await oneFeed({ trust: 'team' } as Partial<FeederEntry>);
    const kind = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    const source = feeder([
      ok(
        page([open(`${kind}-1`, { fingerprint: kind, seenAt: '2026-06-01T00:00:00.000Z' })], 'p-1'),
      ),
      ok(
        page(
          [
            open(`${kind}-2`, {
              fingerprint: kind,
              seenAt: '2026-08-01T00:00:00.000Z',
              title: untrusted('Now customer data is lost'),
            }),
          ],
          'p-2',
        ),
      ),
    ]);
    const { checks } = fixChecks(shippedEverywhere);
    await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    await end(project, 'error_flow_declined');
    await sql`UPDATE runs SET created_at = now() - interval '45 days', finished_at = now() - interval '45 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    const tally = await pollFeed(database(), { ...options(source.feeder), fixes: checks });
    expect(tally).toMatchObject(ok({ stored: 1, started: 1 }));
  });

  test('alone: a declined finding with the same facts starts again only once after 30 days, never twice for the same facts', async () => {
    const project = await oneFeed({ trust: 'team' } as Partial<FeederEntry>);
    const id = `k-${crypto.randomUUID().slice(0, 8)}`;
    const source = feeder([
      ok(page([open(id)], 'p-1')),
      ok(page([open(id, { version: '2099-03-05T00:00:00.000Z' })], 'p-2')),
      ok(page([open(id, { version: '2099-04-05T00:00:00.000Z' })], 'p-3')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await end(project, 'error_flow_declined');
    await sql`UPDATE runs SET created_at = now() - interval '45 days', finished_at = now() - interval '45 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 1 }));
    await endNewest(project);
    await sql`UPDATE runs SET created_at = now() - interval '40 days', finished_at = now() - interval '40 days' WHERE project_id = ${project} AND created_at > now() - interval '1 day'`.execute(
      database(),
    );
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 0 }));
  });

  test('alone: a declined finding with the same facts starts nothing before 30 days', async () => {
    const project = await oneFeed({ trust: 'team' } as Partial<FeederEntry>);
    const id = `m-${crypto.randomUUID().slice(0, 8)}`;
    const source = feeder([
      ok(page([open(id)], 'p-1')),
      ok(page([open(id, { version: '2099-03-05T00:00:00.000Z' })], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await end(project, 'error_flow_declined');
    await sql`UPDATE runs SET created_at = now() - interval '20 days', finished_at = now() - interval '20 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 0 }));
  });

  test('a team card a person wrote with the same text starts nothing after 30 days', async () => {
    const project = await oneFeed({ trust: 'team' } as Partial<FeederEntry>);
    const id = `p-${crypto.randomUUID().slice(0, 8)}`;
    const source = feeder([
      ok(page([card(id)], 'p-1')),
      ok(page([card(id, { version: '2099-03-05T00:00:00.000Z' })], 'p-2')),
    ]);
    await pollFeed(database(), options(source.feeder));
    await end(project, 'error_flow_declined');
    await sql`UPDATE runs SET created_at = now() - interval '45 days', finished_at = now() - interval '45 days' WHERE project_id = ${project}`.execute(
      database(),
    );
    await due(project);
    expect(await pollFeed(database(), options(source.feeder))).toMatchObject(ok({ started: 0 }));
  });
});
