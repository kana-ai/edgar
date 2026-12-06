import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  feedPosition,
  memberId,
  microUsd,
  ok,
  runId,
  untrusted,
  upstreamId,
  type FeedItem,
  type Feeder,
  type ProjectId,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import {
  cardOutcome,
  requestCard,
  serveCards,
  switchFeeds,
  type CardAsk,
  type FeedStatus,
} from '../../src/feeds/cards';
import { cardNamesOf } from '../../src/delivery/public';
import { pollFeed } from '../../src/feeds/poll';
import type { PollOptions } from '../../src/feeds/types';
import { syncFeeds, type FeederEntry } from '../../src/feeds/sync';
import { release, seedProject, testWorkflow } from '../seed';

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
 * Builds a team card.
 * @param id The upstream id.
 * @param overrides The fields that differ.
 * @returns The card.
 */
function card(id: string, overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    upstreamId: upstreamId.parse(id),
    version: '2000-01-01T00:00:00.000Z',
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
 * A feeder whose poll answers one page of cards and whose card read finds a card by id among them.
 * @param cards The cards it holds.
 * @param reads Whether it can read one card.
 * @returns The feeder and what it was asked.
 */
function feeder(cards: readonly FeedItem[], reads: boolean = true) {
  const polled: (string | null)[] = [];
  const read: string[] = [];
  const source: Feeder = {
    poll: async (position) => {
      polled.push(position);
      return ok({ items: cards, next: feedPosition.parse('p-1'), complete: true });
    },
    ...(reads
      ? {
          item: async (reference: string) => {
            read.push(reference);
            return ok(cards.find((each) => each.upstreamId === reference));
          },
        }
      : {}),
  };
  return { source, polled, read };
}

/**
 * The options of one pass over one fake feeder on the cards mount.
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
 * Creates projects with feeders in one sync, which archives the feeds of earlier tests, so only these can be claimed.
 * @param each The mounts of each project, one feeder per mount.
 * @returns The project ids, in order.
 */
async function projects(each: readonly (readonly string[])[]): Promise<readonly ProjectId[]> {
  const ids = [];
  for (let index = 0; index < each.length; index += 1) ids.push(await seedProject(database()));
  const wanted = ids.map((id, index) => ({
    projectId: id,
    feeders: (each[index] ?? []).map((mount): FeederEntry => ({
      mount,
      name: mount,
      poll_seconds: 60,
      workflow: 'test.flow',
      tracker: 'none',
    })),
  }));
  const synced = await transaction(database(), async (open) => ok(await syncFeeds(open, wanted)));
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
  return ids;
}

/**
 * Creates one project with one feeder on the cards mount.
 * @returns The project id.
 */
async function project(): Promise<ProjectId> {
  const [id] = await projects([['cards']]);
  if (id === undefined) throw new Error('no project was made');
  return id;
}

/**
 * Turns the project's cards feed off or on.
 * @param id The project.
 * @param status The new status.
 * @param mount The mount.
 * @returns The switch's result.
 */
function turn(id: ProjectId, status: FeedStatus, mount: string = 'cards') {
  const change =
    status === 'paused'
      ? ({ status, member: null, reason: null } as const)
      : ({ status, member: null } as const);
  return transaction(database(), (open) =>
    switchFeeds(open, { projectId: id, project: 'acme', mount }, change),
  );
}

/**
 * Asks for a run of one card.
 * @param id The project.
 * @param reference The card.
 * @param mount The mount, when named.
 * @returns The request's id, or the refusal.
 */
function ask(id: ProjectId, reference: string, mount?: string) {
  const asked: CardAsk = { projectId: id, project: 'acme', mount, reference, member: null };
  return transaction(database(), (open) => requestCard(open, asked));
}

/**
 * Reads the project's cards cursor and its runs' trigger keys.
 * @param id The project.
 * @returns The cursor and the runs.
 */
async function stateOf(id: ProjectId) {
  const cursor = await database()
    .selectFrom('cursors')
    .innerJoin('feeds', 'feeds.id', 'cursors.feed_id')
    .select(['cursors.position', 'cursors.version', 'cursors.due_at', 'feeds.status'])
    .where('feeds.project_id', '=', id)
    .where('feeds.archived_at', 'is', null)
    .executeTakeFirstOrThrow();
  const runs = await database()
    .selectFrom('runs')
    .select(['id', 'trigger_key'])
    .where('project_id', '=', id)
    .execute();
  return { cursor, runs };
}

/**
 * Makes the project's feeds due now.
 * @param id The project.
 * @returns Once they are due.
 */
async function due(id: ProjectId): Promise<void> {
  await sql`UPDATE cursors SET due_at = now() - interval '1 second' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${id}`.execute(
    database(),
  );
}

describe('switchFeeds', () => {
  test('keeps a paused feed out of the poll with its cursor as it was, and makes it due at once when it is turned on', async () => {
    const id = await project();
    const fake = feeder([card('c-1')]);
    await due(id);
    const before = await stateOf(id);
    const paused = await turn(id, 'paused');
    const polled = await pollFeed(database(), options(fake.source));
    const after = await stateOf(id);
    expect(paused).toEqual(ok([{ name: 'cards', status: 'paused' }]));
    expect(polled).toEqual(ok(undefined));
    expect(fake.polled).toEqual([]);
    expect(after).toEqual({ cursor: { ...before.cursor, status: 'paused' }, runs: [] });
    await sql`UPDATE cursors SET due_at = now() + interval '1 hour' FROM feeds WHERE feeds.id = cursors.feed_id AND feeds.project_id = ${id}`.execute(
      database(),
    );
    expect(await turn(id, 'active')).toEqual(ok([{ name: 'cards', status: 'active' }]));
    const resumed = await pollFeed(database(), options(fake.source));
    expect(resumed.ok && resumed.value?.feed).toBe('cards');
    expect(fake.polled).toEqual([null]);
  });

  test('keeps who paused a feed, when and why, clears it on resume, and logs each change once', async () => {
    const id = await project();
    await database()
      .insertInto('members')
      .values({ identity: 'pauser-identity', email: 'pauser@example.com', display_name: 'Pauser' })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    const pauser = await database()
      .selectFrom('members')
      .select('id')
      .where('email', '=', 'pauser@example.com')
      .executeTakeFirstOrThrow();
    const member = memberId.parse(pauser.id);
    const target = { projectId: id, project: 'acme', mount: 'cards' };
    const pause = { status: 'paused', member, reason: 'Noisy after the deploy' } as const;
    await transaction(database(), (open) => switchFeeds(open, target, pause));
    await transaction(database(), (open) =>
      switchFeeds(open, target, { ...pause, reason: 'A second pause changes nothing' }),
    );
    const paused = await database()
      .selectFrom('feeds')
      .select(['paused_by', 'pause_reason', 'paused_at'])
      .where('project_id', '=', id)
      .executeTakeFirstOrThrow();
    await transaction(database(), (open) =>
      switchFeeds(open, target, { status: 'active', member }),
    );
    const resumed = await database()
      .selectFrom('feeds')
      .select(['paused_by', 'pause_reason', 'paused_at'])
      .where('project_id', '=', id)
      .executeTakeFirstOrThrow();
    const logged = await database()
      .selectFrom('audit_log')
      .select(['actor', 'action', 'target', 'detail'])
      .where('target', '=', 'acme/cards')
      .where('actor', '=', member)
      .orderBy('at')
      .orderBy('id')
      .execute();
    expect(paused).toMatchObject({ paused_by: member, pause_reason: 'Noisy after the deploy' });
    expect(paused.paused_at).toBeInstanceOf(Date);
    expect(resumed).toEqual({ paused_by: null, pause_reason: null, paused_at: null });
    expect(logged).toEqual([
      {
        actor: member,
        action: 'feed.paused',
        target: 'acme/cards',
        detail: { reason: 'Noisy after the deploy' },
      },
      { actor: member, action: 'feed.resumed', target: 'acme/cards', detail: {} },
    ]);
  });

  test('refuses a mount the project has no feeder on', async () => {
    const id = await project();
    const refused = await turn(id, 'paused', 'nowhere');
    expect(refused.ok ? undefined : refused.error.code).toBe('error_feed_not_found');
  });
});

describe('requestCard and serveCards', () => {
  test('start the run a poll would start, so a later poll of the card and a second ask find that run', async () => {
    const id = await project();
    const fake = feeder([card('c-1')]);
    const asked = await ask(id, 'c-1');
    if (!asked.ok) throw new Error('the ask was refused', { cause: asked.error });
    const served = await serveCards(database(), options(fake.source));
    const first = await cardOutcome(database(), asked.value);
    await due(id);
    const newer = feeder([card('c-1', { version: '2099-01-01T00:00:00.000Z' })]);
    const polled = await pollFeed(database(), options(newer.source));
    const again = await ask(id, 'c-1');
    if (!again.ok) throw new Error('the second ask was refused', { cause: again.error });
    const reserved = await serveCards(database(), options(fake.source));
    const second = await cardOutcome(database(), again.value);
    const runs = (await stateOf(id)).runs;
    const run = runId.parse(runs[0]?.id);
    expect([served, reserved]).toEqual([
      ok({ checked: 1, started: 1, failed: 0 }),
      ok({ checked: 1, started: 0, failed: 0 }),
    ]);
    expect(fake.read).toEqual(['c-1', 'c-1']);
    expect(runs.map((run) => run.trigger_key)).toEqual(['cards:c-1']);
    expect(first).toEqual(ok({ runId: run, started: true, failure: null }));
    expect(polled.ok && polled.value?.started).toBe(0);
    expect(second).toEqual(ok({ runId: run, started: false, failure: null }));
  });

  test('give a repeated ask that is still open the same request', async () => {
    const id = await project();
    const first = await ask(id, 'c-2');
    const second = await ask(id, 'c-2');
    expect(first.ok && second.ok && first.value === second.value).toBe(true);
  });

  test('refuse a project with no feeder, two mounts with none named, and a paused feed', async () => {
    const [none, two, paused] = await projects([[], ['cards', 'alerts'], ['cards']]);
    if (none === undefined || two === undefined || paused === undefined)
      throw new Error('the projects were not made');
    const switched = await turn(paused, 'paused');
    const codes = [await ask(none, 'c-1'), await ask(two, 'c-1'), await ask(paused, 'c-1')];
    expect(switched.ok).toBe(true);
    expect(codes.map((each) => (each.ok ? 'ok' : each.error.code))).toEqual([
      'error_feed_not_found',
      'error_feed_ambiguous',
      'error_feed_paused',
    ]);
  });

  test('settle with why when the card is missing, closed, or its feeder cannot read one card', async () => {
    const id = await project();
    const fake = feeder([card('c-closed', { state: 'closed' })]);
    const missing = await ask(id, 'c-gone');
    const closed = await ask(id, 'c-closed');
    const first = await serveCards(database(), options(fake.source));
    const unread = await ask(id, 'c-3');
    const second = await serveCards(database(), options(feeder([], false).source));
    const codes = [];
    for (const asked of [missing, closed, unread]) {
      const outcome = asked.ok ? await cardOutcome(database(), asked.value) : asked;
      codes.push(outcome.ok ? (outcome.value?.failure?.code ?? 'none') : outcome.error.code);
    }
    expect([first, second]).toEqual([
      ok({ checked: 2, started: 0, failed: 2 }),
      ok({ checked: 1, started: 0, failed: 1 }),
    ]);
    expect(codes).toEqual(['error_card_not_found', 'error_card_closed', 'error_card_unsupported']);
    expect((await stateOf(id)).runs).toEqual([]);
  });

  test("settle as Edgar's own a card Edgar filed through another mount, known by its record alone", async () => {
    const id = await project();
    await database()
      .insertInto('filed_cards')
      .values({ tracker: 'board', card: 'c-filed' })
      .execute();
    const asked = await ask(id, 'c-filed');
    const served = await serveCards(database(), options(feeder([card('c-filed')]).source));
    const outcome = asked.ok ? await cardOutcome(database(), asked.value) : asked;
    expect(served).toEqual(ok({ checked: 1, started: 0, failed: 1 }));
    expect(outcome.ok ? outcome.value?.failure?.code : 'refused').toBe('error_card_own');
    expect((await stateOf(id)).runs).toEqual([]);
  });

  test("start a card run an Admin asked for on that Admin's behalf, not the card author's", async () => {
    const id = await project();
    await database()
      .insertInto('members')
      .values([
        { identity: 'admin-identity', email: 'admin@example.com', display_name: 'Admin' },
        { identity: 'team-identity', email: 'team@example.com', display_name: 'Team' },
      ])
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    const admin = await database()
      .selectFrom('members')
      .select('id')
      .where('email', '=', 'admin@example.com')
      .executeTakeFirstOrThrow();
    const requested = card('c-4', { requestedBy: { name: 'Team', email: 'team@example.com' } });
    const asked = await transaction(database(), (open) =>
      requestCard(open, {
        projectId: id,
        project: 'acme',
        mount: undefined,
        reference: 'c-4',
        member: memberId.parse(admin.id),
      }),
    );
    await serveCards(database(), options(feeder([requested]).source));
    const runs = await database()
      .selectFrom('runs')
      .select('requested_by')
      .where('project_id', '=', id)
      .execute();
    expect(asked.ok).toBe(true);
    expect(runs).toEqual([{ requested_by: admin.id }]);
  });
});

describe('serveCards on a card that answers requests, on a tracker of another mount', () => {
  test('looks up the card it names on the tracker before it starts, and writes to that card by its id, as a poll does', async () => {
    const id = await project();
    await sql`UPDATE feeds SET settings = settings || ${jsonb({ tracker: 'board' })} WHERE project_id = ${id}`.execute(
      database(),
    );
    const item = card('c-1', { request: 'head-a', title: untrusted('Fix ACME-12') });
    const asked: string[] = [];
    const board = {
      keyPrefixes: async () => ok(['ACME']),
      cardOf: async (key: string) => {
        asked.push(key);
        return ok({ id: upstreamId.parse('board-card-12'), key, url: 'https://board.example/1' });
      },
    };
    expect((await ask(id, 'c-1')).ok).toBe(true);
    const kinds = new Map([
      ['cards', 'cards'],
      ['board', 'board'],
    ]);
    const cardNames = cardNamesOf(new Map([['board', board]]));
    const tick = { ...options(feeder([item]).source), kinds, cardNames };
    expect(await serveCards(database(), tick)).toMatchObject(ok({ started: 1 }));
    const run = await database()
      .selectFrom('runs')
      .select(sql<string | null>`settings->>'card'`.as('card'))
      .where('project_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(asked).toEqual(['ACME-12']);
    expect(run.card).toBe('board-card-12');
  });
});
