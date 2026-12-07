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
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql, type RawBuilder } from 'kysely';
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
  body: 'The log_line.\n\n* at checkout',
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
 * Rewrites a text as the tracker stores it: a bare link becomes a link whose text is its address, star bullets become dashes, and an underscore is escaped.
 * @param text The text sent.
 * @returns The text stored.
 */
const trackerForm = (text: string) =>
  text
    .replace(/https:\/\/\S+/g, (link) => `[${link}](<${link}>)`)
    .replaceAll('* ', '- ')
    .replaceAll('_', '\\_');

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

/** A write whose answer was lost: it may have landed. */
const lost: ProviderError = {
  code: 'error_tracker_unavailable',
  kind: 'unavailable',
  message: 'm',
  fix: 'f',
  retry: 'permanent',
  progress: 'sent_without_answer',
  provider: 'cards',
  operation: 'issue.retext',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/** The record of a card that keeps no text, no version and no baseline. */
const forgottenRecord = {
  title: null,
  body: null,
  upstream_version: null,
  baseline_title: null,
  baseline_body: null,
};

/** A tracker that holds cards: reads answer what it holds, and a write stores the text in its own form while it answers the text as sent. */
interface FakeTracker {
  readonly retext: CardRetext;
  readonly writes: string[];
  readonly reads: string[];
}

/**
 * Builds a tracker that holds the given cards.
 * @param cards The cards it holds, by id.
 * @param version The version a write stores.
 * @param during What happens while a write is under way, before it lands.
 * @returns The tracker, the texts written and the cards read.
 */
function trackerOf(
  cards: ReadonlyMap<string, StoredCard>,
  version: string,
  during?: () => Promise<void>,
): FakeTracker {
  const held = new Map(cards);
  const writes: string[] = [];
  const reads: string[] = [];
  const retext: CardRetext = {
    read: async (card) => {
      reads.push(card);
      return ok(held.get(card));
    },
    write: async (card, body) => {
      writes.push(body);
      await during?.();
      const title = held.get(card)?.title ?? '';
      held.set(card, stored({ title, body: trackerForm(body) }, version));
      return ok(stored({ title, body }, version));
    },
  };
  return { retext, writes, reads };
}

/**
 * Builds a tracker that holds one card.
 * @param card The card's id.
 * @param live The card as the tracker holds it.
 * @param version The version a write stores.
 * @param during What happens while the write is under way.
 * @returns The tracker.
 */
const oneCard = (
  card: string,
  live: StoredCard,
  version: string,
  during?: () => Promise<void>,
): FakeTracker => trackerOf(new Map([[card, live]]), version, during);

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
    outwardSecrets: [],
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

/**
 * Holds what a locking statement locks for one second in a transaction of the owner's, so a refresh that needs it fails on its lock timeout.
 * @param statement The statement that takes the lock.
 * @returns Once the lock is held, the transaction that releases it.
 */
async function ownerHeld(
  statement: RawBuilder<unknown>,
): Promise<{ readonly released: Promise<unknown> }> {
  const { promise: holding, resolve } = Promise.withResolvers<undefined>();
  const released = asOwner(database(), async (open) => {
    await statement.execute(open);
    resolve(undefined);
    await Bun.sleep(1_000);
  });
  await Promise.race([holding, released]);
  return { released };
}

describe('refreshing the text of a filed card', () => {
  test('writes the full text to a card whose run was cancelled, keeps the card as read back after the write as its baseline, and the next poll of that version starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-a', first, filedText('r-a'))])).toBe(0);
    const version = soon(120);
    const tracker = oneCard('r-a', stored(filedText('r-a'), first), version);
    const report = await refresh(tracker.retext, ['EDG-r-a']);
    const answered = { title: 'Checkout fails', body: trackerForm(newBody('r-a')) };
    expect(tracker.writes).toEqual([newBody('r-a')]);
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
          confirmed: true,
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
    await refresh(oneCard('r-b', stored(filedText('r-b'), first), soon(120)).retext, ['EDG-r-b']);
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
    const answered = { title: 'Checkout fails', body: trackerForm(newBody('r-c')) };
    const racing: Promise<number>[] = [];
    const during = async () => {
      racing.push(poll(project, [filedCard('r-c', version, answered)]));
      await lockWaited();
    };
    const tracker = oneCard('r-c', stored(filedText('r-c'), first), version, during);
    await refresh(tracker.retext, ['EDG-r-c']);
    expect(await Promise.all(racing)).toEqual([0]);
    expect(await edits(project)).toEqual([]);
    expect(await kept('r-c')).toMatchObject({ ...answered, baseline_body: answered.body });
  });

  test('keeps the refreshed text when a poll that read the card before the write stores it after, and keeps a read of the same version', async () => {
    const project = await oneFeed();
    await filedRun(project, 'r-d');
    const first = soon(60);
    expect(await poll(project, [filedCard('r-d', first, filedText('r-d'))])).toBe(0);
    const version = soon(120);
    await refresh(oneCard('r-d', stored(filedText('r-d'), first), version).retext, ['EDG-r-d']);
    expect(await poll(project, [filedCard('r-d', first, filedText('r-d'))])).toBe(0);
    expect(await edits(project)).toEqual([]);
    expect(await kept('r-d')).toMatchObject({ upstream_version: version });
    expect(await poll(project, [filedCard('r-d', version, editedText)])).toBe(1);
    expect(await kept('r-d')).toMatchObject({ ...editedText, upstream_version: version });
  });

  test('skips a card that already says the new text in the tracker form, a closed card, a card a person edited and a card no run holds, writing nothing', async () => {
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
    const tracker = trackerOf(
      new Map([
        [
          's-same',
          stored({ title: 'Checkout fails', body: trackerForm(newBody('s-same')) }, first),
        ],
        ['s-closed', stored(filedText('s-closed'), first, false)],
        ['s-edited', stored(editedText, first)],
        ['s-none', stored(filedText('s-none'), first)],
      ]),
      soon(120),
    );
    const keys = ['EDG-s-same', 'EDG-s-closed', 'EDG-s-edited', 'EDG-s-none'];
    const report = await refresh(tracker.retext, keys);
    expect(report.cards.map((card) => [card.card, card.outcome])).toEqual([
      ['s-same', 'same_text'],
      ['s-closed', 'closed'],
      ['s-edited', 'edited'],
      ['s-none', 'no_run'],
    ]);
    expect(tracker.writes).toEqual([]);
    expect(await audited('s-edited')).toEqual([]);
  });

  test('refreshes a card no poll read since filing while it says what Edgar filed in the tracker form, and skips one a person added words to', async () => {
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
    const shape = await sql<{
      kind: string;
      body: string | null;
    }>`SELECT jsonb_typeof(desired) AS kind, desired->>'body' AS body FROM owed_writes WHERE target = 'n-filed' AND slot = 'file'`.execute(
      database(),
    );
    expect(shape.rows).toEqual([{ kind: 'string', body: null }]);
    const added = `${filedText('n-edited').body}\n\nIt fails on Safari only.`;
    const tracker = trackerOf(
      new Map([
        [
          'n-filed',
          stored(
            { title: 'Checkout fails', body: trackerForm(filedText('n-filed').body) },
            soon(60),
          ),
        ],
        ['n-edited', stored({ title: 'Checkout fails', body: trackerForm(added) }, soon(60))],
      ]),
      soon(120),
    );
    const report = await refresh(tracker.retext, ['EDG-n-filed', 'EDG-n-edited']);
    expect(report.cards.map((card) => [card.card, card.outcome])).toEqual([
      ['n-filed', 'refreshed'],
      ['n-edited', 'edited'],
    ]);
    expect(await kept('n-filed')).toMatchObject({ baseline_body: trackerForm(newBody('n-filed')) });
    expect(await kept('n-edited')).toMatchObject({ baseline_body: null });
  });

  test('keeps a write it cannot confirm with no text and no baseline, so the next read becomes the baseline and starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'u-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('u-a', first, filedText('u-a'))])).toBe(0);
    const reads: string[] = [];
    const retext: CardRetext = {
      read: async (card) => {
        reads.push(card);
        return reads.length <= 2 ? ok(stored(filedText('u-a'), first)) : err(lost);
      },
      write: async () => err(lost),
    };
    const report = await refresh(retext, ['EDG-u-a']);
    expect(report.cards).toMatchObject([
      { card: 'u-a', outcome: 'failed', code: 'error_card_retext_unconfirmed' },
    ]);
    expect(await kept('u-a')).toEqual(forgottenRecord);
    expect(await audited('u-a')).toHaveLength(1);
    const landed = { title: 'Checkout fails', body: trackerForm(newBody('u-a')) };
    expect(await poll(project, [filedCard('u-a', soon(120), landed)])).toBe(0);
    expect(await edits(project)).toEqual([]);
    expect(await kept('u-a')).toMatchObject({ baseline_body: landed.body });
  });

  test('a dry run lists what it would write and writes nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'd-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('d-a', first, filedText('d-a'))])).toBe(0);
    const before = await kept('d-a');
    const tracker = oneCard('d-a', stored(filedText('d-a'), first), soon(120));
    const report = await refresh(tracker.retext, ['EDG-d-a'], { dryRun: true });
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
    expect(tracker.writes).toEqual([]);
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

  test('leaves a card an earlier refresh wrote without reading it, goes on after the card it stopped at once its time is up, and refuses a card to go on after that does not exist', async () => {
    const project = await oneFeed();
    const cards = ['t-a', 't-b', 't-c'];
    for (const card of cards) await filedRun(project, card);
    const first = soon(60);
    expect(
      await poll(
        project,
        cards.map((card) => filedCard(card, first, filedText(card))),
      ),
    ).toBe(0);
    const tracker = trackerOf(
      new Map(cards.map((card) => [card, stored(filedText(card), first)])),
      soon(120),
    );
    const keys = cards.map((card) => `EDG-${card}`);
    const once = await refresh(tracker.retext, keys, { budgetMilliseconds: 0 });
    expect(once).toMatchObject({
      stopped: 'time',
      after: 't-a',
      cards: [{ card: 't-a', outcome: 'refreshed' }],
    });
    const rest = await refresh(tracker.retext, keys, { after: 't-a' });
    expect(rest).toMatchObject({
      stopped: null,
      after: null,
      cards: [
        { card: 't-b', outcome: 'refreshed' },
        { card: 't-c', outcome: 'refreshed' },
      ],
    });
    const again = await refresh(tracker.retext, keys);
    expect(again.cards.map((card) => card.outcome)).toEqual([
      'refreshed_before',
      'refreshed_before',
      'refreshed_before',
    ]);
    expect(tracker.reads).toEqual(cards.flatMap((card) => [card, card, card]));
    const unknown = await retextCards(
      database(),
      retextOptions(tracker.retext, { keys, after: 'no-such-card' }),
    );
    expect(unknown).toMatchObject({ ok: false, error: { code: 'error_card_after_unknown' } });
  });
  test('commits the record with no text before the write, so a refresh that fails after a write that may have landed leaves a record whose next read becomes the baseline, with an unconfirmed audit entry', async () => {
    const project = await oneFeed();
    await filedRun(project, 'f-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('f-a', first, filedText('f-a'))])).toBe(0);
    const during: unknown[] = [];
    const version = soon(120);
    const tracker = oneCard('f-a', stored(filedText('f-a'), first), version, async () => {
      during.push(await kept('f-a'));
    });
    const held: { readonly released: Promise<unknown> }[] = [];
    const retext: CardRetext = {
      write: tracker.retext.write,
      read: async (card, signal) => {
        if (tracker.writes.length > 0)
          held.push(await ownerHeld(sql`LOCK TABLE filed_cards IN SHARE MODE`));
        return tracker.retext.read(card, signal);
      },
    };
    const report = await refresh(retext, ['EDG-f-a']);
    await Promise.all(held.map((hold) => hold.released));
    expect(during).toEqual([forgottenRecord]);
    expect(held).toHaveLength(1);
    expect(report.cards).toMatchObject([
      { card: 'f-a', outcome: 'failed', code: 'error_card_retext_unconfirmed' },
    ]);
    expect(await kept('f-a')).toEqual(forgottenRecord);
    expect(await audited('f-a')).toMatchObject([{ detail: { confirmed: false } }]);
    const landed = { title: 'Checkout fails', body: trackerForm(newBody('f-a')) };
    expect(await poll(project, [filedCard('f-a', version, landed)])).toBe(0);
    expect(await edits(project)).toEqual([]);
  });

  test('leaves the record with no text when a write may have landed and nothing after it can be stored, so the next poll starts nothing', async () => {
    const project = await oneFeed();
    await filedRun(project, 'f-b');
    const first = soon(60);
    expect(await poll(project, [filedCard('f-b', first, filedText('f-b'))])).toBe(0);
    const version = soon(120);
    const tracker = oneCard('f-b', stored(filedText('f-b'), first), version);
    const stranger = memberId.parse('0195f0a0-0000-7000-8000-0000000000ff');
    const report = await refresh(tracker.retext, ['EDG-f-b'], { actor: stranger });
    expect(tracker.writes).toEqual([newBody('f-b')]);
    expect(report.cards).toMatchObject([{ card: 'f-b', outcome: 'failed' }]);
    expect(await kept('f-b')).toEqual(forgottenRecord);
    expect(await audited('f-b')).toEqual([]);
    const landed = { title: 'Checkout fails', body: trackerForm(newBody('f-b')) };
    expect(await poll(project, [filedCard('f-b', version, landed)])).toBe(0);
    expect(await edits(project)).toEqual([]);
  });

  test('keeps a write whose read-back is older than its answer unconfirmed, with no text', async () => {
    const project = await oneFeed();
    await filedRun(project, 'b-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('b-a', first, filedText('b-a'))])).toBe(0);
    const live = stored(filedText('b-a'), first);
    const reads: string[] = [];
    const retext: CardRetext = {
      read: async (card) => {
        reads.push(card);
        return ok(live);
      },
      write: async (card, body) => ok(stored({ title: card, body }, soon(120))),
    };
    const report = await refresh(retext, ['EDG-b-a']);
    expect(reads).toHaveLength(3);
    expect(report.cards).toMatchObject([
      { card: 'b-a', outcome: 'failed', code: 'error_card_retext_unconfirmed' },
    ]);
    expect(await kept('b-a')).toEqual(forgottenRecord);
    expect(await audited('b-a')).toMatchObject([{ detail: { confirmed: false } }]);
  });

  test('takes a write whose answer was lost as landed when the read-back shows the new text, and keeps that text as the baseline', async () => {
    const project = await oneFeed();
    await filedRun(project, 'c-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('c-a', first, filedText('c-a'))])).toBe(0);
    const version = soon(120);
    const landed = { title: 'Checkout fails', body: trackerForm(newBody('c-a')) };
    const reads: string[] = [];
    const retext: CardRetext = {
      read: async (card) => {
        reads.push(card);
        return ok(reads.length <= 2 ? stored(filedText('c-a'), first) : stored(landed, version));
      },
      write: async () => err(lost),
    };
    const report = await refresh(retext, ['EDG-c-a']);
    expect(report.cards).toMatchObject([{ card: 'c-a', outcome: 'refreshed', code: null }]);
    expect(await kept('c-a')).toEqual({
      ...landed,
      upstream_version: version,
      baseline_title: landed.title,
      baseline_body: landed.body,
    });
    expect(await audited('c-a')).toMatchObject([{ detail: { confirmed: true } }]);
    expect(await poll(project, [filedCard('c-a', version, landed)])).toBe(0);
    expect(await edits(project)).toEqual([]);
  });

  test('tells an edit from the record as its lock finds it, not as the refresh first listed it', async () => {
    const project = await oneFeed();
    for (const card of ['x-a', 'x-b']) await filedRun(project, card);
    const first = soon(60);
    const reads = ['x-a', 'x-b'].map((card) => filedCard(card, first, filedText(card)));
    expect(await poll(project, reads)).toBe(0);
    const tracker = trackerOf(
      new Map(['x-a', 'x-b'].map((card) => [card, stored(filedText(card), first)])),
      soon(120),
    );
    const retext: CardRetext = {
      write: tracker.retext.write,
      read: async (card, signal) => {
        if (tracker.reads.length === 0)
          await database()
            .updateTable('filed_cards')
            .set(editedText)
            .where('card', '=', 'x-b')
            .execute();
        return tracker.retext.read(card, signal);
      },
    };
    const report = await refresh(retext, ['EDG-x-a', 'EDG-x-b']);
    expect(report.cards.map((card) => [card.card, card.outcome])).toEqual([
      ['x-a', 'refreshed'],
      ['x-b', 'edited'],
    ]);
    expect(tracker.writes).toEqual([newBody('x-a')]);
  });

  test('redacts the credential values it is given from the text it writes', async () => {
    const project = await oneFeed();
    await filedRun(project, 'o-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('o-a', first, filedText('o-a'))])).toBe(0);
    const secret = 'plain-value-0042';
    const item = { ...runItem('o-a'), body: `The value ${secret} leaked.` };
    await database()
      .updateTable('runs')
      .set({ input: jsonb({ trust: 'team', item }) })
      .where('ticket', '=', 'ALERT-o-a')
      .execute();
    const tracker = oneCard('o-a', stored(filedText('o-a'), first), soon(120));
    await refresh(tracker.retext, ['EDG-o-a'], { outwardSecrets: [secret] });
    expect(tracker.writes).toHaveLength(1);
    expect(tracker.writes.join('')).toContain('The value ');
    expect(tracker.writes.join('')).not.toContain(secret);
  });
  test('leaves a card busy and writes nothing when a poll stores it between the two transactions, and refreshes it on the next refresh', async () => {
    const project = await oneFeed();
    await filedRun(project, 'p-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('p-a', first, filedText('p-a'))])).toBe(0);
    const tracker = oneCard('p-a', stored(filedText('p-a'), first), soon(120));
    const racing: Promise<number>[] = [];
    const retext: CardRetext = {
      write: tracker.retext.write,
      read: async (card, signal) => {
        if (racing.length === 0) {
          racing.push(poll(project, [filedCard('p-a', first, filedText('p-a'))]));
          await lockWaited();
        }
        return tracker.retext.read(card, signal);
      },
    };
    const report = await refresh(retext, ['EDG-p-a']);
    expect(await Promise.all(racing)).toEqual([0]);
    expect(report.cards).toMatchObject([
      { card: 'p-a', outcome: 'failed', code: 'error_card_retext_busy' },
    ]);
    expect(tracker.writes).toEqual([]);
    expect(await kept('p-a')).toMatchObject({ ...filedText('p-a'), upstream_version: first });
    expect(await edits(project)).toEqual([]);
    const again = await refresh(tracker.retext, ['EDG-p-a']);
    expect(again.cards).toMatchObject([{ card: 'p-a', outcome: 'refreshed' }]);
  });

  test('reads the card again before the write, leaves it when a person edited it since the first read, and puts its record back so the edit still starts its retry', async () => {
    const project = await oneFeed();
    await filedRun(project, 'e-a');
    const first = soon(60);
    expect(await poll(project, [filedCard('e-a', first, filedText('e-a'))])).toBe(0);
    const before = await kept('e-a');
    const edited = soon(90);
    const reads: string[] = [];
    const writes: string[] = [];
    const retext: CardRetext = {
      read: async (card) => {
        reads.push(card);
        return ok(
          reads.length === 1 ? stored(filedText('e-a'), first) : stored(editedText, edited),
        );
      },
      write: async (card, body) => {
        writes.push(body);
        return ok(stored({ title: card, body }, soon(120)));
      },
    };
    const report = await refresh(retext, ['EDG-e-a']);
    expect(report.cards).toMatchObject([{ card: 'e-a', outcome: 'edited' }]);
    expect(writes).toEqual([]);
    expect(await kept('e-a')).toEqual(before);
    expect(await poll(project, [filedCard('e-a', edited, editedText)])).toBe(1);
    expect(await edits(project)).toEqual([`retry:edit:e-a:${edited}`]);
  });

  test('fails a card whose record another session holds past half a second, writing and forgetting nothing, and goes on to the next card', async () => {
    const project = await oneFeed();
    for (const card of ['k-a', 'k-b']) await filedRun(project, card);
    const first = soon(60);
    const reads = ['k-a', 'k-b'].map((card) => filedCard(card, first, filedText(card)));
    expect(await poll(project, reads)).toBe(0);
    const before = await kept('k-a');
    const tracker = trackerOf(
      new Map(['k-a', 'k-b'].map((card) => [card, stored(filedText(card), first)])),
      soon(120),
    );
    const hold = await ownerHeld(sql`SELECT 1 FROM filed_cards WHERE card = 'k-a' FOR UPDATE`);
    const report = await refresh(tracker.retext, ['EDG-k-a', 'EDG-k-b']);
    await hold.released;
    expect(report.cards).toMatchObject([
      { card: 'k-a', outcome: 'failed', code: 'error_database_lock_timeout' },
      { card: 'k-b', outcome: 'refreshed' },
    ]);
    expect(tracker.writes).toEqual([newBody('k-b')]);
    expect(tracker.reads.includes('k-a')).toBe(false);
    expect(await kept('k-a')).toEqual(before);
  });
});
