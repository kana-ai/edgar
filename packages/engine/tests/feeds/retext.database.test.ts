import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  err,
  feedPosition,
  memberId,
  microUsd,
  ok,
  untrusted,
  upstreamId,
  type CardRetext,
  type FeedItem,
  type ProjectId,
  type ProviderError,
  type RunId,
  type StoredCard,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { owe } from '../../src/delivery/owe';
import { cardBody } from '../../src/feeds/mirror';
import { pollFeed } from '../../src/feeds/poll';
import { retextCards, type RetextOptions } from '../../src/feeds/retext';
import { syncFeeds } from '../../src/feeds/sync';
import type { PollOptions } from '../../src/feeds/types';
import { placeRun, release, seedProject, seedRun, testWorkflow } from '../seed';

const fresh: { current?: FreshDatabase } = {};

const workflows = [testWorkflow()];

const admin = memberId.parse('0195f0a0-0000-7000-8000-0000000000ad');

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
  await fresh.current.database
    .insertInto('members')
    .values({ id: admin, identity: 'test:admin', email: 'admin@example.com', display_name: 'Ada' })
    .execute();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/** The one line Edgar filed older cards with, which the first read after filing keeps as the baseline. */
const filedText = (card: string) => ({
  title: 'Checkout fails',
  body: `EDGAR is working on this item from cards: https://logs.example.com/${card}`,
});

/** What a person gave a card after it was refreshed. */
const editedText = { title: 'Checkout fails on Safari', body: 'Only on Safari 18.' };

/**
 * The time some seconds from now, as a tracker writes a card's version.
 * @param seconds How many seconds from now.
 * @returns The ISO 8601 time.
 */
const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

/**
 * The item a seeded run of a filed card started from.
 * @param card The filed card's id.
 * @returns The item.
 */
const runItem = (card: string) => ({
  upstreamId: `ALERT-${card}`,
  title: 'Checkout fails',
  body: 'The log line.\n\n* at checkout',
  labels: ['bug'],
  url: `https://logs.example.com/${card}`,
});

/**
 * The text the refresh of a card writes: the same text a new filing would carry.
 * @param card The filed card's id.
 * @returns The text.
 */
const newBody = (card: string) => cardBody('cards', runItem(card));

/**
 * Rewrites a text as the tracker stores it, which turns star bullets into dashes.
 * @param text The text sent.
 * @returns The text stored.
 */
const normalised = (text: string) => text.replaceAll('* ', '- ');

/**
 * Builds a card as the tracker stores it.
 * @param text The title and body.
 * @param version The version.
 * @param open Whether it is open.
 * @returns The card.
 */
const stored = (
  text: { readonly title: string; readonly body: string },
  version: string,
  open = true,
): StoredCard => ({ ...text, version, open });

/**
 * Builds the card Edgar filed as its feeder reads it, written by Edgar's own account.
 * @param card The card's id.
 * @param version Its version.
 * @param text The card's title and body.
 * @returns The item.
 */
const filedCard = (
  card: string,
  version: string,
  text: { readonly title: string; readonly body: string },
): FeedItem => ({
  upstreamId: upstreamId.parse(card),
  version,
  author: { id: 'u-edgar', email: 'edgar@example.com' },
  title: untrusted(text.title),
  body: untrusted(text.body),
  labels: [],
  url: `https://tracker.example.com/${card}`,
  state: 'open',
  assignedToEdgar: true,
});

/**
 * The options of one tick over a feeder that answers one page of filed cards.
 * @param items The page's items.
 * @returns The options.
 */
function pollOptions(items: readonly FeedItem[]): PollOptions {
  const page = {
    items,
    comments: [],
    next: feedPosition.parse(crypto.randomUUID()),
    complete: true,
  };
  return {
    feeders: new Map([['cards', { feeder: { poll: async () => ok(page) }, kind: 'cards' }]]),
    workflows,
    access: { grants: [{ email: 'team@example.com', role: 'operator' }], bots: [] },
    release,
    budget: microUsd.parse(1_000_000),
    deadlineSeconds: 3600,
    timeoutSeconds: 5,
    maxPages: 1,
    signal: new AbortController().signal,
    kinds: new Map([['cards', 'cards']]),
  };
}

/**
 * Creates one project with one card feed on the mount cards, the feeds of earlier tests archived.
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
 * Runs one tick of the project's feed over a page of filed cards.
 * @param project The project.
 * @param items The page's items.
 * @returns How many runs the tick started, or -1 when it failed.
 */
async function poll(project: ProjectId, items: readonly FeedItem[]): Promise<number> {
  await sql`UPDATE cursors SET due_at = now() - interval '1 second' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${project} AND feeds.archived_at IS NULL`.execute(
    database(),
  );
  const tick = await pollFeed(database(), pollOptions(items));
  return tick.ok ? (tick.value?.started ?? -1) : -1;
}

/**
 * Records a card Edgar filed on the mount cards, and seeds the run that filed it.
 * @param project The project.
 * @param card The card's id.
 * @param status How the run ended.
 * @returns The run id.
 */
async function filedRun(
  project: ProjectId,
  card: string,
  status: 'cancelled' | 'failed' | 'succeeded' = 'cancelled',
): Promise<RunId> {
  await database()
    .insertInto('filed_cards')
    .values({ tracker: 'cards', card, key: `EDG-${card}` })
    .execute();
  const run = await seedRun(database(), project);
  await placeRun(database(), run, status);
  const settings = { mode: 'feeder_team', feed: 'cards', tracker: 'cards', card };
  const author = { id: 'author-team', email: 'team@example.com' };
  await database()
    .updateTable('runs')
    .set({
      ticket: `ALERT-${card}`,
      settings: jsonb({ ...settings, intake: { author } }),
      input: jsonb({ trust: 'team', item: runItem(card) }),
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * A tracker whose card reads as given and whose writes the tracker stores rewritten.
 * @param live The card as the tracker stores it before the write.
 * @param version The version the write answers.
 * @param during What happens while the write is under way, before it answers.
 * @returns The capability and the texts written.
 */
function trackerOf(
  live: StoredCard | undefined,
  version: string,
  during?: () => Promise<void>,
): { readonly retext: CardRetext; readonly writes: string[] } {
  const writes: string[] = [];
  const retext: CardRetext = {
    read: async () => ok(live),
    write: async (_card, body) => {
      writes.push(body);
      await during?.();
      return ok(stored({ title: live?.title ?? '', body: normalised(body) }, version));
    },
  };
  return { retext, writes };
}

/**
 * The options of one refresh over the mount cards.
 * @param retext The mount's capability.
 * @param overrides What differs.
 * @returns The options.
 */
function retextOptions(retext: CardRetext, overrides: Partial<RetextOptions> = {}): RetextOptions {
  return {
    trackers: new Map([['cards', { retext }]]),
    keys: undefined,
    after: undefined,
    dryRun: false,
    budgetMilliseconds: 60_000,
    actor: admin,
    redact: (value) => value,
    signal: new AbortController().signal,
    ...overrides,
  };
}

/**
 * Refreshes the given cards' text.
 * @param retext The mount's capability.
 * @param keys The cards' keys.
 * @param overrides What differs.
 * @returns The report.
 */
async function refresh(
  retext: CardRetext,
  keys: readonly string[],
  overrides: Partial<RetextOptions> = {},
) {
  const done = await retextCards(database(), retextOptions(retext, { keys, ...overrides }));
  if (!done.ok) throw new Error('the refresh failed', { cause: done.error });
  return done.value;
}

/**
 * Reads the runs an edit to a filed card started.
 * @param project The project.
 * @returns Their trigger keys.
 */
async function edits(project: ProjectId): Promise<string[]> {
  const rows = await database()
    .selectFrom('runs')
    .select('trigger_key')
    .where('project_id', '=', project)
    .where('trigger_key', 'like', 'retry:edit:%')
    .execute();
  return rows.map((row) => row.trigger_key);
}

/**
 * Reads what a filed card's record keeps of its text.
 * @param card The card's id.
 * @returns The record's text columns.
 */
const kept = (card: string) =>
  database()
    .selectFrom('filed_cards')
    .select(['title', 'body', 'upstream_version', 'baseline_title', 'baseline_body'])
    .where('card', '=', card)
    .executeTakeFirstOrThrow();

/**
 * Reads the audit entries of refreshed cards for one card.
 * @param card The card's id.
 * @returns Their targets and details.
 */
const audited = (card: string) =>
  database()
    .selectFrom('audit_log')
    .select(['actor', 'target', 'detail'])
    .where('action', '=', 'card.text_refreshed')
    .where('target', '=', card)
    .execute();

/**
 * Waits until another session of the test database waits on a lock, or a second and a half passed.
 * @returns Once one waits, or the time ran out.
 */
async function lockWaited(): Promise<void> {
  for (let tries = 0; tries < 75; tries += 1) {
    const found = await sql<{
      waiting: number;
    }>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(
      database(),
    );
    if ((found.rows[0]?.waiting ?? 0) > 0) return;
    await Bun.sleep(20);
  }
}

describe('refreshing the text of a filed card', () => {
  test('writes the full text to a card whose run was cancelled, keeps what the tracker stored as its baseline, and the next poll of that version starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-a', first, filedText('r-a'))])).toBe(0);
    const version = soon(120);
    const { retext, writes } = trackerOf(stored(filedText('r-a'), first), version);
    const report = await refresh(retext, ['EDG-r-a']);
    const answered = { title: 'Checkout fails', body: normalised(newBody('r-a')) };
    expect(writes).toEqual([newBody('r-a')]);
    expect(report).toEqual({
      stopped: null,
      after: null,
      cards: [
        {
          card: 'r-a',
          key: 'EDG-r-a',
          tracker: 'cards',
          currentLength: filedText('r-a').body.length,
          newLength: newBody('r-a').length,
          outcome: 'refreshed',
          code: null,
        },
      ],
    });
    expect(await kept('r-a')).toEqual({
      ...answered,
      upstream_version: version,
      baseline_title: answered.title,
      baseline_body: answered.body,
    });
    expect(await audited('r-a')).toEqual([
      {
        actor: admin,
        target: 'r-a',
        detail: {
          key: 'EDG-r-a',
          tracker: 'cards',
          oldLength: filedText('r-a').body.length,
          newLength: newBody('r-a').length,
        },
      },
    ]);
    expect(await poll(project, [filedCard('r-a', version, answered)])).toBe(0);
    expect(await edits(project)).toEqual([]);
  });

  test("still starts the one retry a person's edit after the refresh starts", async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-b');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-b', first, filedText('r-b'))])).toBe(0);
    const version = soon(120);
    await refresh(trackerOf(stored(filedText('r-b'), first), version).retext, ['EDG-r-b']);
    const edit = filedCard('r-b', soon(180), editedText);
    expect(await poll(project, [edit])).toBe(1);
    expect(await edits(project)).toEqual([`retry:edit:r-b:${edit.version}`]);
  });

  test('makes a poll that reads the new text while the write is under way wait for the refresh, so it starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-c');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-c', first, filedText('r-c'))])).toBe(0);
    const version = soon(120);
    const answered = { title: 'Checkout fails', body: normalised(newBody('r-c')) };
    const racing: Promise<number>[] = [];
    const during = async () => {
      racing.push(poll(project, [filedCard('r-c', version, answered)]));
      await lockWaited();
    };
    await refresh(trackerOf(stored(filedText('r-c'), first), version, during).retext, ['EDG-r-c']);
    expect(await Promise.all(racing)).toEqual([0]);
    expect(await edits(project)).toEqual([]);
    expect(await kept('r-c')).toMatchObject({ ...answered, baseline_body: answered.body });
  });

  test('keeps the refreshed text when a poll that read the card before the write stores it after, so it starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-d');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-d', first, filedText('r-d'))])).toBe(0);
    const version = soon(120);
    await refresh(trackerOf(stored(filedText('r-d'), first), version).retext, ['EDG-r-d']);
    expect(await poll(project, [filedCard('r-d', first, filedText('r-d'))])).toBe(0);
    expect(await edits(project)).toEqual([]);
    expect(await kept('r-d')).toMatchObject({ upstream_version: version });
  });

  test('skips a card that already says the new text, a closed card, a card a person edited and a card no run holds, writing nothing', async () => {
    const project = await oneFeed();
    for (const card of ['s-same', 's-closed', 's-edited']) await filedRun(project, card);
    await database()
      .insertInto('filed_cards')
      .values({ tracker: 'cards', card: 's-none', key: 'EDG-s-none' })
      .execute();
    const first = soon(60);
    const reads = ['s-same', 's-closed', 's-edited'].map((card) =>
      filedCard(card, first, filedText(card)),
    );
    expect(await poll(project, reads)).toBe(0);
    const lives = new Map([
      ['s-same', stored({ title: 'Checkout fails', body: newBody('s-same') }, first)],
      ['s-closed', stored(filedText('s-closed'), first, false)],
      ['s-edited', stored(editedText, first)],
      ['s-none', stored(filedText('s-none'), first)],
    ]);
    const writes: string[] = [];
    const retext: CardRetext = {
      read: async (card) => ok(lives.get(card)),
      write: async (_card, body) => {
        writes.push(body);
        return ok(stored(editedText, first));
      },
    };
    const keys = ['EDG-s-same', 'EDG-s-closed', 'EDG-s-edited', 'EDG-s-none'];
    const report = await refresh(retext, keys);
    expect(report.cards.map((card) => [card.card, card.outcome])).toEqual([
      ['s-same', 'same_text'],
      ['s-closed', 'closed'],
      ['s-edited', 'edited'],
      ['s-none', 'no_run'],
    ]);
    expect(writes).toEqual([]);
    expect(await audited('s-edited')).toEqual([]);
  });

  test('refreshes a card no poll read since filing only while it says what Edgar filed', async () => {
    const project = await oneFeed();
    const runs = new Map<string, RunId>();
    for (const card of ['n-filed', 'n-edited']) runs.set(card, await filedRun(project, card));
    for (const [card, run] of runs)
      await transaction(database(), async (open) =>
        ok(
          await owe(open, {
            extension: 'cards',
            target: card,
            slot: 'file',
            desired: JSON.stringify({ key: `k:${card}`, ...filedText(card) }),
            runId: run,
          }),
        ),
      );
    const lives = new Map([
      ['n-filed', stored(filedText('n-filed'), soon(60))],
      ['n-edited', stored(editedText, soon(60))],
    ]);
    const retext: CardRetext = {
      read: async (card) => ok(lives.get(card)),
      write: async (_card, body) => ok(stored({ title: 'Checkout fails', body }, soon(120))),
    };
    const report = await refresh(retext, ['EDG-n-filed', 'EDG-n-edited']);
    expect(report.cards.map((card) => [card.card, card.outcome])).toEqual([
      ['n-filed', 'refreshed'],
      ['n-edited', 'edited'],
    ]);
    expect(await kept('n-filed')).toMatchObject({ baseline_body: newBody('n-filed') });
    expect(await kept('n-edited')).toMatchObject({ baseline_body: null });
  });

  test('a dry run lists what it would write and writes nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'd-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('d-a', first, filedText('d-a'))])).toBe(0);
    const before = await kept('d-a');
    const { retext, writes } = trackerOf(stored(filedText('d-a'), first), soon(120));
    const report = await refresh(retext, ['EDG-d-a'], { dryRun: true });
    expect(report.cards).toEqual([
      {
        card: 'd-a',
        key: 'EDG-d-a',
        tracker: 'cards',
        currentLength: filedText('d-a').body.length,
        newLength: newBody('d-a').length,
        outcome: 'planned',
        code: null,
      },
    ]);
    expect(writes).toEqual([]);
    expect(await kept('d-a')).toEqual(before);
    expect(await audited('d-a')).toEqual([]);
  });

  test('stops at a rate limit, and names a tracker that cannot refresh a text', async () => {
    const project = await oneFeed();
    for (const card of ['l-a', 'l-b']) await filedRun(project, card);
    const limited: ProviderError = {
      code: 'error_tracker_rate_limited',
      kind: 'rate_limited',
      message: 'm',
      fix: 'f',
      retry: 'temporary',
      progress: 'refused',
      provider: 'cards',
      operation: 'issue.text',
      vendorCode: undefined,
      target: undefined,
      cause: undefined,
    };
    const retext: CardRetext = {
      read: async () => err(limited),
      write: async () => err(limited),
    };
    const report = await refresh(retext, ['EDG-l-a', 'EDG-l-b']);
    expect(report).toMatchObject({
      stopped: 'rate_limited',
      cards: [{ card: 'l-a', outcome: 'failed', code: 'error_tracker_rate_limited' }],
    });
    const unsupported = await retextCards(database(), {
      ...retextOptions(retext, { keys: ['EDG-l-a'] }),
      trackers: new Map([['cards', {}]]),
    });
    expect(unsupported).toMatchObject({
      ok: true,
      value: { cards: [{ outcome: 'failed', code: 'error_card_retext_unsupported' }] },
    });
  });

  test('leaves a card an earlier refresh wrote without reading it, and goes on after the card it stopped at once its time is up', async () => {
    const project = await oneFeed();
    for (const card of ['t-a', 't-b', 't-c']) await filedRun(project, card);
    const first = soon(60);
    const reads = ['t-a', 't-b', 't-c'].map((card) => filedCard(card, first, filedText(card)));
    expect(await poll(project, reads)).toBe(0);
    const reading: string[] = [];
    const retext: CardRetext = {
      read: async (card) => {
        reading.push(card);
        return ok(stored(filedText(card), first));
      },
      write: async (card, body) => ok(stored({ title: 'Checkout fails', body }, soon(120))),
    };
    const keys = ['EDG-t-a', 'EDG-t-b', 'EDG-t-c'];
    const once = await refresh(retext, keys, { budgetMilliseconds: 0 });
    expect(once).toMatchObject({
      stopped: 'time',
      after: 't-a',
      cards: [{ card: 't-a', outcome: 'refreshed' }],
    });
    const rest = await refresh(retext, keys, { after: 't-a' });
    expect(rest).toMatchObject({
      stopped: null,
      after: null,
      cards: [
        { card: 't-b', outcome: 'refreshed' },
        { card: 't-c', outcome: 'refreshed' },
      ],
    });
    const again = await refresh(retext, keys);
    expect(again.cards.map((card) => card.outcome)).toEqual([
      'refreshed_before',
      'refreshed_before',
      'refreshed_before',
    ]);
    expect(reading).toEqual(['t-a', 't-b', 't-c']);
  });
});
