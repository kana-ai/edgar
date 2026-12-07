import {
  collectorPrint,
  windowFile,
  windowInvestigate,
  type WindowFinding,
} from '@edgar/extension-workflows';
import { ProjectFile, type Project } from '@edgar/configuration';
import {
  incidentMarker,
  microUsd,
  cardIdOf,
  cardRequestOf,
  ok,
  type LogSource,
  projectId,
  runId,
  upstreamId,
  type CardRequest,
  type ProjectId,
  type RunId,
  type Tracker,
} from '@edgar/core';
import { transaction } from '@edgar/database';
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { trackerTarget } from '@edgar/engine';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import {
  filingTrackers,
  startProjectWindows,
  unfiledWindows,
  windowPorts,
} from '../../src/process/windows';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

beforeAll(async () => {
  fresh.current = await freshDatabase(4);
});

afterAll(async () => {
  await fresh.current?.drop();
});

/** Every test files on the same tracker, source and day, so each starts with no card owed and an empty day ledger. */
beforeEach(async () => {
  await asOwner(current().database, async (open) => {
    await sql`DELETE FROM owed_writes`.execute(open);
    await sql`DELETE FROM incident_days`.execute(open);
  });
});

const signal = new AbortController().signal;

const print = '0123456789abcdef';

/**
 * Inserts a project row.
 * @param slug Its slug.
 * @returns The project id.
 */
async function seedProject(slug: string): Promise<ProjectId> {
  const row = await current()
    .database.insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'digest' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return projectId.parse(row.id);
}

/**
 * Builds a project that investigates one log source every 15 minutes.
 * @param name The project's name.
 * @param tracker The tracker its findings go to.
 * @param hidden Whether its repository is private.
 * @param agent Whether an agent reads each window.
 * @returns The loaded project.
 */
function investigating(name: string, tracker = 'cards', hidden = false, agent = true): Project {
  const file = ProjectFile.parse({
    project: { name },
    repositories: [{ url: `https://example.com/${name}`, private: hidden }],
    investigate: [{ source: 'logs', tracker, every_minutes: 15, agent }],
  });
  return { folder: `/w/projects/${name}`, file };
}

/**
 * Builds a tracker that files each key once and lists one marked incident and one card that names none.
 * @returns The tracker and the cards it filed by key.
 */
function filingTracker() {
  const opened = new Map<string, CardRequest>();
  const tracker: Tracker = {
    keyPrefixes: async () => ok([]),
    write: async () => ok({ remoteId: 'comment-1' }),
    find: async () => ok('absent'),
    file: async (card) => {
      if (!opened.has(card.key)) opened.set(card.key, card);
      const key = `card-${[...opened.keys()].indexOf(card.key) + 1}`;
      return ok({ key, url: `https://example.com/${key}` });
    },
    incidents: async (query) =>
      ok(
        query.cursor === null
          ? {
              cards: [
                {
                  id: upstreamId.parse('card-7'),
                  url: 'https://example.com/card-7',
                  title: 'Timeouts',
                  body: `Seen.\n\n${incidentMarker(print)}`,
                },
                {
                  id: upstreamId.parse('card-8'),
                  url: 'https://example.com/card-8',
                  title: 'A person wrote this',
                  body: 'No marker.',
                },
              ],
              next: 'page-2',
            }
          : { cards: [], next: null },
      ),
  };
  return { tracker, opened };
}

/** A tracker that only comments, as one with neither file nor incidents. */
const talking: Tracker = {
  keyPrefixes: async () => ok([]),
  write: async () => ok({ remoteId: 'comment-1' }),
  find: async () => ok('absent'),
};

/**
 * Builds both window workflows on ports over the given trackers.
 * @param trackers The trackers by mount id.
 * @returns Each workflow.
 */
function workflows(trackers: ReadonlyMap<string, Tracker>) {
  const ports = windowPorts(current().database, new Map(), trackers, []);
  const [investigate, file] = [windowInvestigate(ports), windowFile(ports)];
  if (!investigate.ok || !file.ok) throw new Error('a window workflow did not build');
  return { investigate: investigate.value, file: file.value };
}

/**
 * Builds a finding of the test fingerprint.
 * @param status New, or an open incident seen again.
 * @param incident The incident's card when it is seen again.
 * @returns The finding.
 */
function finding(status: WindowFinding['status'], incident: string | null = null): WindowFinding {
  return {
    fingerprint: print,
    status,
    incident,
    title: 'Database timeouts',
    description: 'The api times out talking to the database.',
    service: 'api',
    severity: 'error',
    seen: 3,
    evidence: [
      {
        ref: `logs:2026-11-28T05:01:00.000Z:abcdef01`,
        first: '2026-11-28T05:01:00.000Z',
        last: '2026-11-28T05:09:00.000Z',
        sample: 'timeout talking to db after 30s\n```',
      },
    ],
  };
}

describe('startProjectWindows', () => {
  test('starts one window.investigate run per window of each entry, none on a repeat, and none for a project with no row', async () => {
    const id = await seedProject('watched');
    const projects = [investigating('watched'), investigating('unseeded')];
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const pass = {
      ...workflows(trackers),
      release: 'test-release',
      budget: microUsd.parse(12_500_000),
      filing: filingTrackers(trackers),
    };
    const database = current().database;
    const at = (time: string) => ({ ...pass, now: new Date(time) });
    const first = await startProjectWindows(database, projects, at('2026-11-28T05:07:00.000Z'));
    const repeat = await startProjectWindows(database, projects, at('2026-11-28T05:14:59.000Z'));
    const next = await startProjectWindows(database, projects, at('2026-11-28T05:17:00.000Z'));
    expect([first, repeat, next]).toEqual([
      { ok: true, value: { checked: 1 } },
      { ok: true, value: { checked: 0 } },
      { ok: true, value: { checked: 1 } },
    ]);
    const runs = await database
      .selectFrom('runs')
      .select(['workflow', 'trigger_key', 'input', 'budget_micro_usd'])
      .where('project_id', '=', id)
      .orderBy('trigger_key')
      .execute();
    expect(runs).toEqual([
      {
        workflow: 'window.investigate',
        trigger_key: 'investigate:logs:2026-11-28T05:00:00.000Z',
        input: {
          source: 'logs',
          tracker: 'cards',
          since: '2026-11-28T04:45:00.000Z',
          until: '2026-11-28T05:00:00.000Z',
        },
        budget_micro_usd: 12_500_000,
      },
      {
        workflow: 'window.investigate',
        trigger_key: 'investigate:logs:2026-11-28T05:15:00.000Z',
        input: {
          source: 'logs',
          tracker: 'cards',
          since: '2026-11-28T05:00:00.000Z',
          until: '2026-11-28T05:15:00.000Z',
        },
        budget_micro_usd: 12_500_000,
      },
    ]);
  });

  test('starts window.file for an entry no agent reads', async () => {
    const id = await seedProject('unread');
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const started = await startProjectWindows(
      current().database,
      [investigating('unread', 'cards', true, false)],
      {
        ...workflows(trackers),
        release: 'test-release',
        budget: microUsd.parse(12_500_000),
        filing: filingTrackers(trackers),
        now: new Date('2026-11-28T05:07:00.000Z'),
      },
    );
    expect(started).toEqual(ok({ checked: 1 }));
    const run = await current()
      .database.selectFrom('runs')
      .select(['workflow', 'trigger_key', 'ticket', 'requested_by'])
      .where('project_id', '=', id)
      .executeTakeFirst();
    expect(run).toEqual({
      workflow: 'window.file',
      trigger_key: 'investigate:logs:2026-11-28T05:00:00.000Z',
      ticket: null,
      requested_by: null,
    });
  });

  test('starts no run for a window whose tracker cannot file or list cards, and names that entry', async () => {
    const id = await seedProject('talking');
    const projects = [investigating('talking', 'notes')];
    const trackers = new Map([
      ['cards', filingTracker().tracker],
      ['notes', talking],
    ]);
    const filing = filingTrackers(trackers);
    expect([...filing]).toEqual(['cards']);
    expect(unfiledWindows(projects, filing)).toEqual(['talking/investigate: logs on notes']);
    const pass = {
      ...workflows(trackers),
      release: 'test-release',
      budget: microUsd.parse(Number.MAX_SAFE_INTEGER),
      filing,
      now: new Date('2026-11-28T05:07:00.000Z'),
    };
    expect(await startProjectWindows(current().database, projects, pass)).toEqual(
      ok({ checked: 0 }),
    );
    const runs = await current()
      .database.selectFrom('runs')
      .select('id')
      .where('project_id', '=', id)
      .execute();
    expect(runs).toEqual([]);
  });
});

/**
 * Starts one window run to hang owed writes on.
 * @param slug The project's slug.
 * @param now When the window starts, so the window ends at the quarter hour before.
 * @returns The run id.
 */
async function windowRunOf(slug: string, now = '2026-11-28T05:07:00.000Z'): Promise<RunId> {
  const id = await seedProject(slug);
  const trackers = new Map([['cards', filingTracker().tracker]]);
  const pass = {
    ...workflows(trackers),
    release: 'test-release',
    budget: microUsd.parse(Number.MAX_SAFE_INTEGER),
    filing: filingTrackers(trackers),
    now: new Date(now),
  };
  await startProjectWindows(current().database, [investigating(slug)], pass);
  const row = await current()
    .database.selectFrom('runs')
    .select('id')
    .where('project_id', '=', id)
    .executeTakeFirstOrThrow();
  return runId.parse(row.id);
}

/**
 * Builds a log source that reads nothing and files with a daily cap.
 * @param dailyCap The most new cards a day.
 * @returns The source.
 */
function cappedSource(dailyCap: number): LogSource {
  return {
    read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
    filing: { dailyCap },
  };
}

/**
 * Reads the writes some runs owe, by slot, with their desired values.
 * @param runs The runs.
 * @returns Each write's slot, target and desired value, ordered by slot and target.
 */
async function owedOf(runs: readonly RunId[]) {
  const rows = await current()
    .database.selectFrom('owed_writes')
    .select(['slot', 'target', 'desired'])
    .where('run_id', 'in', runs)
    .orderBy('slot')
    .orderBy('target')
    .execute();
  return rows.map((row) => ({
    slot: row.slot,
    target: row.target,
    desired: typeof row.desired === 'string' ? row.desired : '',
  }));
}

/**
 * Waits until another session of the test database waits on a lock, polling every 10 ms for up to a second, and goes on either way.
 * @returns Whether a session waited.
 */
async function lockWaited(): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const waiting = await asOwner(current().database, (open) =>
      sql<{ readonly n: number }>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(open),
    );
    if ((waiting.rows[0]?.n ?? 0) > 0) return true;
    await Bun.sleep(10);
  }
  return false;
}

describe('windowPorts under one writer a day', () => {
  const other = { ...finding('new'), fingerprint: 'fedcba9876543210', title: 'Queue stalls' };

  test('two windows filing at the same moment file one card per fingerprint and one collector, within the cap', async () => {
    const [first, second] = [await windowRunOf('race-a'), await windowRunOf('race-b')];
    const projects = [investigating('race-a'), investigating('race-b')];
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const ports = windowPorts(
      current().database,
      new Map([['logs', cappedSource(1)]]),
      trackers,
      projects,
    );
    const filedFirst = Promise.withResolvers<undefined>();
    const held = Promise.withResolvers<undefined>();
    const racing = transaction(current().database, async (open) => {
      await ports.file({ runId: first, step: 'filed', transaction: open }, 'cards', finding('new'));
      filedFirst.resolve(undefined);
      await held.promise;
      return ok(undefined);
    });
    await filedFirst.promise;
    const late = transaction(current().database, async (open) => {
      const context = { runId: second, step: 'filed', transaction: open };
      await ports.file(context, 'cards', other);
      await ports.file(context, 'cards', finding('new'));
      return ok(undefined);
    });
    await lockWaited();
    held.resolve(undefined);
    expect([await racing, await late]).toEqual([ok(undefined), ok(undefined)]);
    const cards = (await owedOf([first, second])).filter((write) => write.slot === 'file');
    expect(cards.map((card) => cardRequestOf(card.desired, 'key')?.title)).toEqual([
      'Database timeouts',
      'logs is unhealthy: more faults than the daily cap on 2026-11-28',
    ]);
  });

  test('files one collector a day, however many windows gather faults onto it', async () => {
    const [first, second] = [await windowRunOf('gather-a'), await windowRunOf('gather-b')];
    const projects = [investigating('gather-a'), investigating('gather-b')];
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const ports = windowPorts(
      current().database,
      new Map([['logs', cappedSource(1)]]),
      trackers,
      projects,
    );
    const collector = { ...other, fingerprint: collectorPrint('logs', '2026-11-28') };
    for (const run of [first, second])
      await transaction(current().database, async (open) => {
        await ports.file({ runId: run, step: 'filed', transaction: open }, 'cards', collector);
        return ok(undefined);
      });
    const cards = (await owedOf([first, second])).filter((write) => write.slot === 'file');
    expect(cards).toHaveLength(1);
  });

  test('notes an open incident once a day, and carries what came after the note to the next day', async () => {
    const [first, second] = [await windowRunOf('noted-a'), await windowRunOf('noted-b')];
    const next = await windowRunOf('noted-c', '2026-11-29T05:07:00.000Z');
    const projects = ['noted-a', 'noted-b', 'noted-c'].map((slug) => investigating(slug));
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const ports = windowPorts(current().database, new Map(), trackers, projects);
    for (const run of [first, second, next])
      await transaction(current().database, async (open) => {
        const context = { runId: run, step: 'filed', transaction: open };
        await ports.file(context, 'cards', finding('seen_again', 'card-7'));
        return ok(undefined);
      });
    const notes = (await owedOf([first, second, next])).filter(
      (write) => write.target === 'card-7',
    );
    expect(notes.map((note) => note.desired.split('.')[0])).toEqual([
      'Seen again 3 times since the last note',
      'Seen again 6 times since the last note',
    ]);
  });
});

describe('windowPorts', () => {
  test('lists the open incidents the tracker marks, page by page, and leaves out a card that names none', async () => {
    const ports = windowPorts(
      current().database,
      new Map(),
      new Map([['cards', filingTracker().tracker]]),
      [],
    );
    const context = {
      runId: runId.parse('019ac8a0-0000-7000-8000-000000000002'),
      step: 'evidence',
    };
    expect(await ports.incidents(context, 'cards', signal)).toEqual(
      ok([{ fingerprint: print, title: 'Timeouts', target: 'card-7' }]),
    );
  });

  test('lists an open card with no marker as the incident Edgar recorded when it filed the card, through a mount since renamed too, so a window counts it and files no new card', async () => {
    const recorded = 'fedcba9876543210';
    await current()
      .database.insertInto('filed_cards')
      .values({ tracker: 'old-board', card: 'card-8', source: 'logs', fingerprint: recorded })
      .execute();
    const ports = windowPorts(
      current().database,
      new Map(),
      new Map([['board', filingTracker().tracker]]),
      [],
    );
    const context = {
      runId: runId.parse('019ac8a0-0000-7000-8000-000000000003'),
      step: 'evidence',
    };
    const listed = await ports.incidents(context, 'board', signal);
    await asOwner(current().database, (open) =>
      open.deleteFrom('filed_cards').where('card', '=', 'card-8').execute(),
    );
    expect(listed).toEqual(
      ok([
        { fingerprint: print, title: 'Timeouts', target: 'card-7' },
        { fingerprint: recorded, title: 'A person wrote this', target: 'card-8' },
      ]),
    );
  });

  test('records the card a new finding files with its source and incident, so the next window and the own-fault reader know it with no marker', async () => {
    const run = await windowRunOf('recorded');
    const ports = windowPorts(
      current().database,
      new Map(),
      new Map([['cards', filingTracker().tracker]]),
      [investigating('recorded')],
    );
    await transaction(current().database, async (open) => {
      await ports.file({ runId: run, step: 'filed', transaction: open }, 'cards', finding('new'));
      return ok(undefined);
    });
    const recorded = await current()
      .database.selectFrom('filed_cards')
      .select(['tracker', 'source', 'fingerprint'])
      .where('card', '=', cardIdOf(`logs:2026-11-28:${print}`))
      .execute();
    expect(recorded).toEqual([{ tracker: 'cards', source: 'logs', fingerprint: print }]);
  });

  test('queues a new finding as one card once, which its key files once however often it is sent, and a finding seen again as a note on its incident', async () => {
    const run = await windowRunOf('filed');
    const { tracker, opened } = filingTracker();
    const ports = windowPorts(current().database, new Map(), new Map([['cards', tracker]]), [
      investigating('filed'),
    ]);
    const filed = await transaction(current().database, async (open) => {
      const context = { runId: run, step: 'filed', transaction: open };
      const first = await ports.file(context, 'cards', finding('new'));
      const again = await ports.file(context, 'cards', finding('new'));
      const note = await ports.file(context, 'cards', finding('seen_again', 'card-7'));
      return ok([first, again, note]);
    });
    expect(filed).toEqual(ok([ok(undefined), ok(undefined), ok(undefined)]));
    const rows = await current()
      .database.selectFrom('owed_writes')
      .selectAll()
      .where('run_id', '=', run)
      .orderBy('slot')
      .execute();
    expect(rows.map((row) => [row.slot, row.target, row.version])).toEqual([
      ['comment:incident-2026-11-28', 'card-7', 1],
      ['file', `logs:2026-11-28:${print}`, 1],
    ]);
    const [, card] = rows;
    if (card === undefined || typeof card.desired !== 'string') throw new Error('no card was owed');
    expect(JSON.parse(card.desired)).toMatchObject({
      title: 'Database timeouts',
      labels: ['incident'],
      assign: false,
    });
    expect(card.desired).not.toContain('<!-- edgar:');
    const delivery = trackerTarget(new Map([['cards', tracker]]));
    const write = {
      id: card.id,
      extension: card.extension,
      target: card.target,
      slot: card.slot,
      desired: card.desired,
      version: card.version,
      runId: run,
      attempts: 1,
      possiblySent: true,
      lease: { epoch: 1, tokenHash: Buffer.alloc(32) },
    };
    const filedCard = ok({ key: 'card-1', url: 'https://example.com/card-1' });
    expect(await delivery.write(write, signal)).toEqual(filedCard);
    expect(await delivery.write(write, signal)).toEqual(filedCard);
    expect([...opened.values()].map((each) => [each.labels, each.assign])).toEqual([
      [['incident'], false],
    ]);
  });

  test.each([
    ['a private repository keeps the log lines', true],
    ['a public repository shows no log line', false],
  ])('on %s, the new card and the note on an open incident', async (_name, hidden) => {
    const slug = hidden ? 'private-filed' : 'public-filed';
    const run = await windowRunOf(slug);
    const trackers = new Map([['cards', filingTracker().tracker]]);
    const ports = windowPorts(current().database, new Map(), trackers, [
      investigating(slug, 'cards', hidden),
    ]);
    await transaction(current().database, async (open) => {
      const context = { runId: run, step: 'filed', transaction: open };
      await ports.file(context, 'cards', finding('new'));
      await ports.file(context, 'cards', finding('seen_again', 'card-7'));
      return ok(undefined);
    });
    const rows = await current()
      .database.selectFrom('owed_writes')
      .select(['slot', 'desired'])
      .where('run_id', '=', run)
      .orderBy('slot')
      .execute();
    const [note, card] = rows.map((row) => (typeof row.desired === 'string' ? row.desired : ''));
    const body = cardRequestOf(card ?? '', 'key')?.body ?? '';
    for (const text of [note ?? '', body]) {
      expect(text).toContain(
        'Seen 3 times between 2026-11-28T04:45:00.000Z and 2026-11-28T05:00:00.000Z.',
      );
      expect(text.includes('timeout talking to db after 30s')).toBe(hidden);
      expect(text.includes('Log lines:')).toBe(hidden);
      expect(text.includes('\n````\n2026-11-28T05:01:00.000Z to')).toBe(hidden);
    }
    expect(body).not.toContain('<!-- edgar:');
  });

  test('files a new card as its source says, and counts the cards the source filed on the window day, its collector included', async () => {
    const run = await windowRunOf('routed');
    const quiet: LogSource = {
      read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
      filing: { dailyCap: 10, team: 'OPS', assignee: 'dana@acme.example', label: 'edgar-fault' },
    };
    const ports = windowPorts(
      current().database,
      new Map([['logs', quiet]]),
      new Map([['cards', filingTracker().tracker]]),
      [investigating('routed')],
    );
    const input = {
      source: 'logs',
      tracker: 'cards',
      since: '2026-11-28T04:45:00.000Z',
      until: '2026-11-28T05:00:00.000Z',
    };
    const asking = { runId: run, step: 'evidence' };
    expect(await ports.filedToday(asking, input, signal)).toEqual(ok(0));
    const collector = { ...finding('new'), fingerprint: collectorPrint('logs', '2026-11-28') };
    await transaction(current().database, async (open) => {
      const context = { runId: run, step: 'filed', transaction: open };
      await ports.file(context, 'cards', finding('new'));
      await ports.file(context, 'cards', collector);
      return ok(undefined);
    });
    expect(await ports.filedToday(asking, input, signal)).toEqual(ok(2));
    const nextDay = { ...input, until: '2026-11-29T00:15:00.000Z' };
    expect(await ports.filedToday(asking, nextDay, signal)).toEqual(ok(0));
    const row = await current()
      .database.selectFrom('owed_writes')
      .select('desired')
      .where('target', '=', `logs:2026-11-28:${print}`)
      .executeTakeFirstOrThrow();
    const desired = typeof row.desired === 'string' ? row.desired : '';
    const card = cardRequestOf(desired, 'key');
    expect(card).toMatchObject({
      labels: ['incident', 'edgar-fault'],
      team: 'OPS',
      assignee: 'dana@acme.example',
    });
    expect(card?.assign).toBeUndefined();
    expect(card?.body).not.toContain('<!-- edgar:');
    const recorded = await current()
      .database.selectFrom('filed_cards')
      .select(['source', 'fingerprint'])
      .where('tracker', '=', 'cards')
      .where('card', '=', cardIdOf(`logs:2026-11-28:${print}`))
      .execute();
    expect(recorded).toEqual([{ source: 'logs', fingerprint: print }]);
  });

  test('refuses to list or file on a tracker that cannot file or list cards', async () => {
    const ports = windowPorts(current().database, new Map(), new Map([['notes', talking]]), []);
    const context = {
      runId: runId.parse('019ac8a0-0000-7000-8000-000000000002'),
      step: 'evidence',
    };
    const listed = await ports.incidents(context, 'notes', signal);
    const filed = await transaction(current().database, async (open) =>
      ports.file({ ...context, step: 'filed', transaction: open }, 'notes', finding('new')),
    );
    const refused = { code: 'error_window_filing_unsupported', retry: 'permanent' };
    expect(listed).toMatchObject({ ok: false, error: refused });
    expect(filed).toMatchObject({ ok: false, error: refused });
  });
});
