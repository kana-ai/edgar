import { SQL } from 'bun';
import { WorkspaceFile, ProjectFile, type Workspace } from '@edgar/configuration';
import {
  err,
  microUsd,
  ok,
  projectId,
  type Silence,
  workerId,
  type ProjectId,
  type RunId,
  type WorkerId,
  type Notifier,
} from '@edgar/core';
import {
  createDatabase,
  defaultSessionLimits,
  jsonb,
  transaction,
  type Database,
} from '@edgar/database';
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import {
  builtInDelivery,
  builtInOwedTarget,
  claimRuns,
  extraNotifierSubscriber,
  notifierSubscriber,
  silenceSubscriber,
  type OutboxMessage,
  commit,
  createRun,
  defineLocalStep,
  defineWorkflow,
  notifyWake,
  reap,
  startEngine,
  type Engine,
  type Workflow,
} from '@edgar/engine';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { deliveryOf } from '../../src/process/delivery';
import { startDaemonEngine } from '../../src/process/engine';
import { beat } from '../../src/process/heartbeat';
import { mountHost } from '../../src/process/mounts';
import { createLogger } from '../../src/process/logger';

const release = 'test-release';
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
  fresh.current = await freshDatabase(10);
});

afterAll(async () => {
  await fresh.current?.drop();
});

const quick = defineWorkflow({
  name: 'race.flow',
  steps: [
    defineLocalStep({
      name: 'quick',
      stage: 0,
      kind: 'local',
      input: z.unknown(),
      output: z.unknown(),
      run: async () => ok(null),
    }),
  ],
});

/**
 * The one-step workflow both engines race on.
 * @returns The checked workflow.
 */
function workflow(): Workflow {
  if (!quick.ok) throw new Error('the test workflow is invalid');
  return quick.value;
}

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
 * Inserts a worker row, as a process that registered and then lost its lease would have.
 * @returns The worker id.
 */
async function seedWorker(): Promise<WorkerId> {
  const row = await current()
    .database.insertInto('workers')
    .values({ release, pid: 1, slots: 1 })
    .returning('id')
    .executeTakeFirstOrThrow();
  return workerId.parse(row.id);
}

/**
 * Starts pending runs of the race workflow in one project and wakes the engines.
 * @param project The project.
 * @param count How many runs.
 * @returns The run ids.
 */
async function startRuns(project: ProjectId, count: number): Promise<readonly RunId[]> {
  const created = await transaction(current().database, async (open) => {
    const runs: RunId[] = [];
    for (let index = 0; index < count; index += 1) {
      const run = await createRun(open, {
        projectId: project,
        workflow: workflow(),
        release,
        triggerKey: crypto.randomUUID(),
        title: 'Race run',
        ticket: null,
        requestedBy: null,
        budget: microUsd.parse(1_000_000),
        deadline: new Date(Date.now() + 3_600_000),
        settings: {},
        input: null,
        actor: { kind: 'engine', id: 'test' },
      });
      runs.push(run.runId);
    }
    await notifyWake(open);
    return ok(runs);
  });
  if (!created.ok) throw new Error('the runs did not start', { cause: created.error });
  return created.value;
}

/**
 * Starts an engine on its own pool, as a separate worker process would.
 * @param database The engine's pool.
 * @param signal Stops it.
 * @returns The running engine.
 */
async function engineOn(database: Database, signal: AbortSignal): Promise<Engine> {
  const started = await startEngine({
    database,
    url: current().applicationURL,
    release,
    workflows: [workflow()],
    slots: 2,
    deliver: builtInDelivery,
    owed: builtInOwedTarget,
    secrets: [],
    signal,
    log: () => undefined,
    retention: async () => ok('forever'),
  });
  if (!started.ok) throw new Error('the engine did not start', { cause: started.error });
  return started.value;
}

/**
 * Polls until every run succeeded, or the time runs out.
 * @param runs The runs.
 * @param milliseconds How long to wait at most.
 * @returns The statuses last read.
 */
async function settled(runs: readonly RunId[], milliseconds: number): Promise<readonly string[]> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const rows = await current()
      .database.selectFrom('runs')
      .select('status')
      .where('id', 'in', runs)
      .execute();
    const statuses = rows.map((row) => row.status);
    if (statuses.every((status) => status === 'succeeded') || Date.now() > deadline)
      return statuses;
    await Bun.sleep(100);
  }
}

/**
 * Reads the workers that claimed each run, in claim order.
 * @param runs The runs.
 * @returns The claiming worker ids by run.
 */
async function claimsOf(runs: readonly RunId[]): Promise<ReadonlyMap<string, readonly string[]>> {
  const rows = await current()
    .database.selectFrom('step_events')
    .select(['run_id', 'data'])
    .where('run_id', 'in', runs)
    .where('type', '=', 'run_claimed')
    .orderBy('n')
    .execute();
  const claims = new Map<string, string[]>();
  for (const row of rows) {
    const worker = z.object({ worker: z.string() }).parse(row.data).worker;
    claims.set(row.run_id, [...(claims.get(row.run_id) ?? []), worker]);
  }
  return claims;
}

describe('two engines in one database', () => {
  test('never claim a run twice while racing on the same queue', async () => {
    const runs = await startRuns(await seedProject('race-many'), 12);
    const pools = [0, 1].map(() =>
      createDatabase({ ...defaultSessionLimits, url: current().applicationURL, poolSize: 8 }),
    );
    const controller = new AbortController();
    const engines = await Promise.all(pools.map((pool) => engineOn(pool, controller.signal)));
    const statuses = await settled(runs, 20_000);
    controller.abort();
    await Promise.all(engines.map((engine) => engine.stopped));
    await Promise.all(pools.map((pool) => pool.destroy()));
    const claims = await claimsOf(runs);
    const workers = new Set<string>(engines.map((engine) => engine.workerId));
    expect(statuses).toEqual(runs.map(() => 'succeeded'));
    expect(runs.map((run) => claims.get(run)?.length)).toEqual(runs.map(() => 1));
    expect([...claims.values()].flat().every((worker) => workers.has(worker))).toBe(true);
  });

  test('refuse the late write of a worker whose lease was reaped and claimed by another', async () => {
    const [run] = await startRuns(await seedProject('race-lapsed'), 1);
    if (run === undefined) throw new Error('no run');
    const loser = await seedWorker();
    const claimed = await transaction(current().database, async (open) =>
      ok(
        await claimRuns(open, {
          workerId: loser,
          free: 1,
          after: null,
          workflows: [workflow()],
          release,
        }),
      ),
    );
    const fence = claimed.ok
      ? claimed.value.find((entry) => entry.fence.runId === run)?.fence
      : undefined;
    if (fence === undefined) throw new Error('the losing worker did not claim the run');
    await current()
      .database.updateTable('leases')
      .set({ expires_at: new Date(Date.now() - 1_000) })
      .where('subject_id', '=', run)
      .execute();
    const reaped = await reap(current().database, { release, limit: 50, random: () => 0 });
    await current()
      .database.updateTable('runs')
      .set({ ready_at: new Date() })
      .where('id', '=', run)
      .execute();
    const controller = new AbortController();
    const winner = await engineOn(current().database, controller.signal);
    const statuses = await settled([run], 20_000);
    controller.abort();
    await winner.stopped;
    const late = await transaction(current().database, (open) =>
      commit(open, {
        runId: run,
        actor: { kind: 'holder', fence },
        release,
        run: { from: 'claimed', to: 'running' },
        event: { type: 'run_started', data: {} },
      }),
    );
    expect(reaped).toMatchObject({ ok: true, value: { reaped: 1 } });
    expect(statuses).toEqual(['succeeded']);
    expect((await claimsOf([run])).get(run)).toEqual([loser, winner.workerId]);
    expect(late).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
  });
});

describe('beat', () => {
  const past = new Date('2026-01-01T00:00:00Z');

  /**
   * Reads a worker's heartbeat.
   * @param worker The worker.
   * @returns Its heartbeat_at.
   */
  async function heartbeatOf(worker: WorkerId): Promise<Date> {
    const row = await current()
      .database.selectFrom('workers')
      .select('heartbeat_at')
      .where('id', '=', worker)
      .executeTakeFirstOrThrow();
    return row.heartbeat_at;
  }

  test('stamps the worker row while every pass is healthy, and leaves it while one lags', async () => {
    const [healthy, lagging] = [await seedWorker(), await seedWorker()];
    await current()
      .database.updateTable('workers')
      .set({ heartbeat_at: past })
      .where('id', 'in', [healthy, lagging])
      .execute();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    expect(await beat(current().database, { workerId: healthy, lagging: () => [] }, logger)).toBe(
      true,
    );
    expect(
      await beat(current().database, { workerId: lagging, lagging: () => ['claim'] }, logger),
    ).toBe(false);
    expect((await heartbeatOf(healthy)).getTime()).toBeGreaterThan(past.getTime());
    expect(await heartbeatOf(lagging)).toEqual(past);
    expect(
      lines.map((line) => z.object({ message: z.string() }).parse(JSON.parse(line)).message),
    ).toEqual(['heartbeat', 'heartbeat']);
  });

  test('logs a stamp the database refused, with its code', async () => {
    const worker = await seedWorker();
    const broken = current().database.withPlugin({
      transformQuery: () => {
        throw new Error('Connection terminated unexpectedly');
      },
      transformResult: async (args) => args.result,
    });
    const lines: string[] = [];
    const stamped = await beat(
      broken,
      { workerId: worker, lagging: () => [] },
      createLogger((line) => {
        lines.push(line);
      }),
    );
    expect(stamped).toBe(false);
    const logged = lines.map((line) =>
      z.object({ message: z.string(), code: z.string().optional() }).parse(JSON.parse(line)),
    );
    expect(logged.at(-1)).toMatchObject({
      message: 'heartbeat not stamped',
      code: 'error_database_unavailable',
    });
  });
});

describe('startDaemonEngine', () => {
  test('migrates, syncs the projects and their feeds, starts healthy and stops, and tells people nothing that a worker started, stopped or was restarted, which only the logs record', async () => {
    await seedProject('fed');
    const root = mkdtempSync(join(tmpdir(), 'edgar-workspace-'));
    const fed = ProjectFile.parse({
      project: { name: 'fed' },
      repositories: [{ url: 'https://example.com/fed' }],
      feeders: [{ mount: 'cards', workflow: 'card.to-pr' }],
      investigate: [{ source: 'logs', tracker: 'cards', every_minutes: 15 }],
    });
    const unknown = ProjectFile.parse({ ...fed, project: { name: 'unseeded' } });
    const workspace: Workspace = {
      root,
      file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
      projects: [
        { folder: join(root, 'projects/fed'), file: fed },
        { folder: join(root, 'projects/unseeded'), file: unknown },
      ],
    };
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const fatal = (thrown: unknown): void => {
      throw new Error('a timer failed', { cause: thrown });
    };
    const admin = new SQL(current().url);
    await admin.unsafe('ALTER ROLE edgar_application WITH NOLOGIN PASSWORD NULL');
    await admin.close();
    const application = new URL(current().url);
    application.username = 'edgar_application';
    application.password = 'edgar_application';
    const environment = {
      EDGAR_DATABASE_URL: current().url,
      EDGAR_APPLICATION_DATABASE_URL: application.toString(),
    };
    let clock = new Date('2099-01-02T10:03:00Z');
    const context = { logger, fatal, load: async () => ok([]), now: () => clock };
    const started = await startDaemonEngine(workspace, environment, release, context);
    if (!started.ok) throw new Error('the engine did not start', { cause: started.error });
    const check = started.value.check();
    await started.value.stop();
    const killed = '592f0770dca1469f9bc25faa40fe5430';
    const watched = { ...context, watchdogKilled: killed };
    const again = await startDaemonEngine(workspace, environment, release, watched);
    if (!again.ok) throw new Error('the engine did not start again', { cause: again.error });
    await again.value.stop();
    clock = new Date('2099-01-02T10:20:00Z');
    const later = await startDaemonEngine(workspace, environment, release, context);
    if (!later.ok) throw new Error('the engine did not start later', { cause: later.error });
    await later.value.stop();
    rmSync(root, { recursive: true, force: true });
    const warned = lines.find((line) => line.includes('"message":"feeders not polled"'));
    expect(warned).toContain('"level":"warn"');
    expect(warned).toContain('"feeders":["fed/cards: card.to-pr","unseeded/cards: card.to-pr"]');
    const unrun = lines.find((line) => line.includes('"message":"investigate entries not run"'));
    expect(unrun).toContain('"level":"warn"');
    expect(unrun).toContain('"entries":["fed/investigate: logs","unseeded/investigate: logs"]');
    const feeds = await current()
      .database.selectFrom('feeds')
      .select(['name', 'extension'])
      .where('archived_at', 'is', null)
      .execute();
    const messages = lines.map((line) =>
      z.object({ message: z.string() }).passthrough().parse(JSON.parse(line)),
    );
    expect(check.status).toBe('pass');
    expect(feeds).toEqual([
      { name: 'cards', extension: 'cards' },
      { name: 'cards', extension: 'cards' },
    ]);
    expect(messages.find((entry) => entry.message === 'projects synced')).toMatchObject({
      active: ['fed', 'unseeded'],
    });
    expect(messages.map((entry) => entry.message)).not.toContain('feeders skipped');
    expect(messages.map((entry) => entry.message)).toContain('engine started');
    expect(messages.map((entry) => entry.message)).not.toContain('health notice not queued');
    const health = await current()
      .database.selectFrom('outbox')
      .select(['subscriber', 'dedupe_key', 'run_id', 'payload'])
      .where((where) =>
        where.or([
          where('dedupe_key', 'like', 'health:started:%'),
          where('dedupe_key', 'like', 'health:stopped:%'),
        ]),
      )
      .orderBy('id')
      .execute();
    const restarts = await current()
      .database.selectFrom('outbox')
      .select('dedupe_key')
      .where('dedupe_key', 'like', 'health:watchdog:%')
      .execute();
    expect([health, restarts]).toEqual([[], []]);
  });
});

/**
 * Builds a claimed outbox message for one subscriber.
 * @param subscriber Who it goes to.
 * @returns The message.
 */
function messageTo(subscriber: string): OutboxMessage {
  return {
    id: '019ac8a0-0000-7000-8000-0000000000aa',
    subscriber,
    runId: null,
    dedupeKey: 'notice-1',
    payload: {},
    attempts: 1,
    maxAttempts: 5,
    lease: { epoch: 1, tokenHash: Buffer.alloc(32) },
  };
}

/**
 * A notifier that records each post under its name.
 * @param name The notifier's name, which is also the thread of its posts.
 * @param posted Where each post's name goes.
 * @returns The notifier.
 */
function namedNotifier(name: string, posted: string[]): Notifier {
  return {
    post: async () => {
      posted.push(name);
      return ok({ thread: name });
    },
    find: async () => ok('absent'),
  };
}

describe('mountHost', () => {
  test('gives each mount its own state on the database, which another worker reads', async () => {
    const host = mountHost({}, current().database, [], createLogger(), []);
    expect(await host.state?.('mail').write('sent', ['op-1'], null)).toEqual(ok({ version: 1 }));
    const other = mountHost({}, current().database, [], createLogger(), []);
    expect(await other.state?.('mail').read('sent')).toEqual(ok({ value: ['op-1'], version: 1 }));
    expect(await other.state?.('chat').read('sent')).toEqual(ok(null));
  });

  test("names every repository of the workspace's projects, as owner/name with the forge its project file names, even one no feeder lists", () => {
    const project = (name: string, repositories: readonly unknown[]) => ({
      folder: `/w/projects/${name}`,
      file: ProjectFile.parse({ project: { name }, repositories }),
    });
    const projects = [
      project('api', [{ url: 'https://github.com/octo/api.git' }]),
      project('web', [
        { url: 'https://github.com/octo/web', forge: 'oss' },
        { url: 'https://github.com/octo/assets' },
      ]),
    ];
    expect(mountHost({}, current().database, [], createLogger(), projects).projects).toEqual([
      { project: 'api', repository: 'octo/api', forge: undefined },
      { project: 'web', repository: 'octo/web', forge: 'oss' },
      { project: 'web', repository: 'octo/assets', forge: undefined },
    ]);
  });

  test("writes a mount's log lines to the worker's log, at their level", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const host = mountHost({}, current().database, [], logger, []);
    host.log?.info('rerun asked', { path: 'actions.rerun_job' });
    host.log?.warn('send not remembered', { code: 'error_test_unavailable' });
    host.log?.error('post failed', {});
    expect(lines.map((line): unknown => JSON.parse(line))).toMatchObject([
      { level: 'info', message: 'rerun asked', path: 'actions.rerun_job' },
      { level: 'warn', message: 'send not remembered', code: 'error_test_unavailable' },
      { level: 'error', message: 'post failed' },
    ]);
  });
});

describe('deliveryOf', () => {
  test('posts a notice to the first notifier and copies it to the others, each copy to its own mount, and skips a copy whose mount is gone', async () => {
    const posted: string[] = [];
    const notifiers = new Map([
      ['chat', namedNotifier('chat', posted)],
      ['mail', namedNotifier('mail', posted)],
    ]);
    const deliver = deliveryOf(current().database, notifiers, undefined);
    const signal = new AbortController().signal;
    const payload = { kind: 'question', card: { title: 'Fix the login' }, question: 'Keep it?' };
    const notice = { ...messageTo(notifierSubscriber), dedupeKey: 'routed-1', payload };
    expect(await deliver(notice, signal)).toEqual(ok({ thread: 'chat' }));
    const copies = await current()
      .database.selectFrom('outbox')
      .select(['subscriber', 'payload'])
      .where('dedupe_key', '=', 'routed-1')
      .execute();
    await asOwner(current().database, (open) =>
      open.deleteFrom('outbox').where('dedupe_key', '=', 'routed-1').execute(),
    );
    const copy = { ...messageTo(extraNotifierSubscriber('mail')), payload };
    expect(await deliver(copy, signal)).toEqual(ok({ thread: 'mail' }));
    const gone = { ...messageTo(extraNotifierSubscriber('gone')), payload };
    expect(await deliver(gone, signal)).toEqual(ok('skipped'));
    expect(copies).toEqual([{ subscriber: 'notifier:mail', payload }]);
    expect(posted).toEqual(['chat', 'mail']);
  });

  test("gives a thread's reply to the first chat notifier when a mail list is mounted before it, and a feed problem to the mail list", async () => {
    const posted: string[] = [];
    const send = async () => ok(undefined);
    const mail: Notifier = {
      ...namedNotifier('mail', posted),
      personal: { channel: 'email', service: 'Mail', send },
    };
    const notifiers = new Map([
      ['mail', mail],
      ['chat', namedNotifier('chat', posted)],
    ]);
    const deliver = deliveryOf(current().database, notifiers, undefined);
    const signal = new AbortController().signal;
    await current()
      .database.insertInto('outbox')
      .values({
        subscriber: notifierSubscriber,
        dedupe_key: 'asked-1',
        payload: jsonb({
          kind: 'question',
          card: { title: 'Fix the login' },
          question: 'Keep it?',
        }),
        max_attempts: 5,
        status: 'delivered',
        delivered_at: new Date(),
        thread: 'chat',
      })
      .execute();
    const update = {
      kind: 'question_update',
      question: 'asked-1',
      update: { kind: 'answered', by: { name: 'Ada' } },
    };
    const reply = { ...messageTo(notifierSubscriber), dedupeKey: 'reply-1', payload: update };
    expect(await deliver(reply, signal)).toEqual(ok({ thread: 'chat' }));
    const problem = { kind: 'health', state: 'unhealthy', summary: 'The acme feed failed.' };
    const health = { ...messageTo(notifierSubscriber), dedupeKey: 'health-1', payload: problem };
    expect(await deliver(health, signal)).toEqual(ok('skipped'));
    const copy = { ...messageTo(extraNotifierSubscriber('mail')), payload: problem };
    expect(await deliver(copy, signal)).toEqual(ok({ thread: 'mail' }));
    expect(posted).toEqual(['chat', 'mail']);
    await asOwner(current().database, (open) => open.deleteFrom('outbox').execute());
  });

  test('skips a notice when no notifier is mounted, and refuses a subscriber nobody serves', async () => {
    const deliver = deliveryOf(current().database, new Map(), undefined);
    const signal = new AbortController().signal;
    expect(await deliver(messageTo(notifierSubscriber), signal)).toEqual(ok('skipped'));
    expect(await deliver(messageTo('nobody'), signal)).toMatchObject({ ok: false });
  });

  test('hands a finding to close to the feeder of the mount it came from, then keeps the decision about what it holds', async () => {
    const finding = 'acme/api|GHSA-aaaa-bbbb-cccc|package.json';
    const asked: Silence[] = [];
    const feeder = {
      poll: async () => err(unpolled),
      silence: async (silence: Silence) => {
        asked.push(silence);
        return ok(undefined);
      },
    };
    const deliver = deliveryOf(
      current().database,
      new Map(),
      undefined,
      new Map([['alerts', feeder]]),
    );
    const payload = {
      mount: 'alerts',
      upstreamId: 'acme/api/dependabot/7',
      note: 'We accept this.',
      reason: 'accepted',
      decidedAt: '2026-11-20T10:00:00.000Z',
      findings: [finding],
    };
    const sent = await deliver(
      { ...messageTo(silenceSubscriber), payload },
      new AbortController().signal,
    );
    expect(sent).toEqual(ok(undefined));
    expect(asked).toMatchObject([{ upstreamId: 'acme/api/dependabot/7', reason: 'accepted' }]);
    const kept = await current()
      .database.selectFrom('decisions')
      .select(['finding', 'note'])
      .where('extension', '=', 'alerts')
      .execute();
    expect(kept).toEqual([{ finding, note: payload.note }]);
  });
});

const unpolled = {
  code: 'error_test_unpolled',
  kind: 'internal',
  message: 'not polled',
  fix: 'none',
  retry: 'permanent',
  progress: 'not_sent',
  provider: 'test',
  operation: 'poll',
  target: undefined,
  vendorCode: undefined,
  cause: undefined,
} as const;
