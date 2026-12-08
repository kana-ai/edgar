import { afterAll, describe, expect, test } from 'bun:test';
import { AccessSection, ProjectFile } from '@edgar/configuration';
import {
  cardIdOf,
  err,
  ok,
  runId as runIdSchema,
  upstreamId,
  type OwedWrite,
  type RunId,
} from '@edgar/core';
import { jsonb, transaction, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import type { LocalContext } from '@edgar/engine';
import { cardWorkflow, likeness } from '@edgar/extension-workflows';
import { asOwner, freshDatabase, race, type Racer } from '@edgar/database/harness';
import {
  adminOf,
  askOf,
  claimsOf,
  familyOf,
  commentOf,
  decideOf,
  cardNamingOf,
  claimWriterOf,
  handOverOf,
  notifyOf,
  othersOf,
  oweOf,
  paceOf,
  parentOf,
  projectOf,
  pullHeldOf,
  reviewedOf,
  reviewLevelOf,
  storedOf,
  toldReadyOf,
  unfinishedOf,
} from '../../src/cards/records';
import { z } from 'zod';
import { askSubscriber } from '../../src/process/asks';
import { seedProject, seedRun, seedStep, type RunColumns } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const web = {
  folder: '/w/projects/web',
  file: ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/octo/web.git' }],
    checks: [{ name: 'unit', run: 'bun test' }],
  }),
};

/** The database and edgar.toml's knobs every project port of these tests reads with. */
const context = { database: fresh.database, knobs: {} };

const projects = new Map<string, Promise<string>>();

/**
 * Inserts a run of a project, inserting the project the first time its slug is named.
 * @param slug The project's slug.
 * @returns The run id.
 */
async function runOf(slug: string): Promise<RunId> {
  const project = projects.get(slug) ?? seedProject(fresh.database, slug);
  projects.set(slug, project);
  return runIdSchema.parse(await seedRun(fresh.database, await project));
}

/**
 * Inserts a step row with its stored input.
 * @param run The run.
 * @param columns The step's name, order, iteration and input.
 * @returns Once inserted.
 */
async function stepOf(
  run: RunId,
  columns: {
    readonly name: string;
    readonly seq: number;
    readonly iteration: number;
    readonly input: JsonValue;
  },
): Promise<void> {
  await fresh.database
    .insertInto('steps')
    .values({
      run_id: run,
      name: columns.name,
      seq: columns.seq,
      iteration: columns.iteration,
      stage: 0,
      kind: 'agent',
      display: 'model',
      max_attempts: 3,
      input: jsonb(columns.input),
    })
    .execute();
}

/** Where a running run another run's wait may count goes next: a wait on a person or a merge, parked, failed or cancelled. */
type Moved = 'person' | 'merge' | 'parked' | 'failed' | 'cancelled';

/**
 * Moves a running run to a state, with the columns its status needs.
 * @param run The run.
 * @param to Where it goes.
 * @returns Once moved.
 */
async function moveTo(run: RunId, to: Moved): Promise<void> {
  const update = fresh.database.updateTable('runs').where('id', '=', run);
  const ended = { finished_at: new Date() };
  const failure = jsonb({ code: 'error_step_failed', message: 'failed' });
  const later = new Date(Date.now() + 3_600_000);
  switch (to) {
    case 'person':
      await update.set({ status: 'waiting', waiting_on: 'person' }).execute();
      return;
    case 'merge':
      await update.set({ status: 'waiting', waiting_on: 'signal', wake_at: later }).execute();
      return;
    case 'parked':
      await update.set({ status: 'parked', park_reason: 'crash_budget' }).execute();
      return;
    case 'failed':
      await update.set({ status: 'failed', failure, ...ended }).execute();
      return;
    case 'cancelled':
      await update.set({ status: 'cancelled', ...ended }).execute();
      return;
    default:
      to satisfies never;
      throw new Error('unreachable');
  }
}

describe('the naming port', () => {
  test("reads the card filed for the run's finding, whether a machine wrote it, its tracker and the mount of its feed, and no card before it is filed", async () => {
    const run = await runOf('filed');
    const read = cardNamingOf(fresh.database);
    expect(await read({ runId: run, step: 'draft' })).toEqual({
      ok: true,
      value: { filed: undefined, machine: false, from: undefined, tracker: undefined },
    });
    const filed = { key: 'ABC-7', url: 'https://tracker.example.com/ABC-7' };
    const project = await fresh.database
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: project.project_id,
        extension: 'scanner',
        name: 'alerts',
        settings: jsonb({}),
        poll_seconds: 60,
      })
      .execute();
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb({ tracker: 'board', source: 'scanner', feed: 'alerts', filed }) })
      .where('id', '=', run)
      .execute();
    expect(await read({ runId: run, step: 'draft' })).toEqual({
      ok: true,
      value: { filed, machine: true, from: 'scanner', tracker: 'board' },
    });
  });
});

describe('the stored port', () => {
  test('reads the input of the latest iteration of an earlier step', async () => {
    const run = await runOf('stored');
    await stepOf(run, { name: 'review', seq: 4, iteration: 0, input: { round: 1 } });
    await stepOf(run, { name: 'review', seq: 9, iteration: 1, input: { round: 2 } });
    expect(await storedOf(fresh.database)({ runId: run, step: 'reviewed' }, 'review')).toEqual({
      ok: true,
      value: { round: 2 },
    });
  });

  test('refuses a step the run never stored, for good', async () => {
    const run = await runOf('unstored');
    expect(await storedOf(fresh.database)({ runId: run, step: 'triaged' }, 'triage')).toMatchObject(
      {
        ok: false,
        error: { code: 'error_step_input_missing', retry: 'permanent' },
      },
    );
  });

  test("reads in a local step's own transaction", async () => {
    const run = await runOf('local');
    const read = await transaction(fresh.database, async (open) => {
      await open
        .insertInto('steps')
        .values({
          run_id: run,
          name: 'plan',
          seq: 1,
          stage: 1,
          kind: 'agent',
          display: 'model',
          max_attempts: 3,
          input: jsonb({ planned: true }),
        })
        .execute();
      const local: LocalContext = { runId: run, step: 'planned', transaction: open };
      return ok(await storedOf(fresh.database)(local, 'plan'));
    });
    expect(read).toEqual({ ok: true, value: { ok: true, value: { planned: true } } });
  });
});

describe('the admin port', () => {
  test('tells an Admin by the GitHub account their grant links, and refuses any other member or an unlinked account', async () => {
    const access = AccessSection.parse({
      grants: [
        { email: 'boss@example.com', role: 'admin', github_id: 7 },
        { email: 'dev@example.com', role: 'operator', github_id: 8 },
      ],
    });
    await fresh.database
      .insertInto('members')
      .values([
        { identity: 'boss', email: 'boss@example.com', display_name: 'Boss', role: 'admin' },
        { identity: 'dev', email: 'dev@example.com', display_name: 'Dev', role: 'operator' },
      ])
      .execute();
    const admin = adminOf(fresh.database, access);
    const run = await runOf('admins');
    const said = await Promise.all(
      ['7', '8', '9'].map((account) => admin({ runId: run, step: 'chosen' }, account)),
    );
    expect(said).toEqual([
      { ok: true, value: true },
      { ok: true, value: false },
      { ok: true, value: false },
    ]);
  });
});

describe('the review level port', () => {
  test("reads the level of the member the author's grant links, and the default for one who picked none or an unlinked author", async () => {
    const access = AccessSection.parse({
      grants: [
        { email: 'picky@example.com', role: 'operator', github_id: 17 },
        { email: 'quiet@example.com', role: 'operator', github_id: 18 },
      ],
    });
    await fresh.database
      .insertInto('members')
      .values([
        {
          identity: 'picky',
          email: 'picky@example.com',
          display_name: 'Picky',
          review_level: 'review_only',
        },
        { identity: 'quiet', email: 'quiet@example.com', display_name: 'Quiet' },
      ])
      .execute();
    const level = reviewLevelOf(fresh.database, access);
    const run = await runOf('levels');
    const said = await Promise.all(
      ['17', '18', '19'].map((account) => level({ runId: run, step: 'posted' }, account)),
    );
    expect(said).toEqual([
      { ok: true, value: 'review_only' },
      { ok: true, value: 'just_fix_it' },
      { ok: true, value: 'just_fix_it' },
    ]);
  });
});

describe('the project port', () => {
  test("reads the run's project as the workspace configures it, on the one forge", async () => {
    const run = await runOf('web');
    const project = projectOf({ ...context, projects: [web], forges: ['github'] });
    expect(await project({ runId: run, step: 'seen' })).toEqual({
      ok: true,
      value: {
        mount: 'github',
        repository: 'octo/web',
        defaultBranch: 'main',
        checks: [{ name: 'unit', run: 'bun test' }],
        ci: 'expected',
        signOff: false,
        labels: [],
        protected: [],
        neverEdit: [],
        notices: [],
        bugLabels: ['bug'],
        approvals: [],
        stages: {},
        knobs: {
          growthRatio: 1.5,
          extraFiles: 2,
          bounceWithoutFindings: true,
          bounceReadsFirst: false,
          fullFirstReview: false,
        },
        analyze: false,
        allowInstalls: false,
        neighbours: [],
        private: false,
        configuration: {
          repository: { url: 'https://github.com/octo/web.git', branch: null },
          checks: [{ name: 'unit', run: 'bun test' }],
        },
      },
    });
  });

  test('lists every repository of each other project, so a move may prove the code in any of them', async () => {
    const run = await runOf('web');
    const api = {
      folder: '/w/projects/api',
      file: ProjectFile.parse({
        project: { name: 'api' },
        repositories: [
          { url: 'https://github.com/octo/api.git' },
          { url: 'https://github.com/octo/api-workers' },
        ],
      }),
    };
    const project = projectOf({ ...context, projects: [web, api], forges: ['github'] });
    const read = await project({ runId: run, step: 'seen' });
    expect(read.ok ? read.value.neighbours : read.error).toEqual([
      { project: 'api', repository: 'octo/api', repositories: ['octo/api', 'octo/api-workers'] },
    ]);
  });

  test("reads each stage's agent, timeout, approval and whether it runs", async () => {
    const run = await runOf('web');
    const staged = {
      ...web,
      file: ProjectFile.parse({
        project: { name: 'web' },
        repositories: [{ url: 'https://github.com/octo/web.git' }],
        stages: {
          review: { agent: 'careful-reviewer', approval: 'before' },
          bounce: { enabled: false, timeout_minutes: 30 },
        },
      }),
    };
    const project = projectOf({ ...context, projects: [staged], forges: ['github'] });
    expect(await project({ runId: run, step: 'seen' })).toMatchObject({
      ok: true,
      value: {
        stages: {
          review: { agent: 'careful-reviewer', approval: 'before', timeoutMinutes: 240 },
          bounce: { approval: 'none', enabled: false, timeoutMinutes: 30 },
        },
      },
    });
  });

  test("reads card.to-pr's knobs, the project file's over edgar.toml's", async () => {
    const run = await runOf('web');
    const tuned = {
      ...web,
      file: ProjectFile.parse({
        project: { name: 'web' },
        repositories: [{ url: 'https://github.com/octo/web.git' }],
        workflows: { 'card.to-pr': { review_extra_files: 4 } },
      }),
    };
    const knobs = { 'card.to-pr': { review_growth_ratio: 2, review_extra_files: 1 } };
    const project = projectOf({ ...context, knobs, projects: [tuned], forges: ['github'] });
    expect(await project({ runId: run, step: 'seen' })).toMatchObject({
      ok: true,
      value: {
        knobs: {
          growthRatio: 2,
          extraFiles: 4,
          bounceWithoutFindings: true,
          bounceReadsFirst: false,
          fullFirstReview: false,
        },
      },
    });
  });

  test('reads a repository with CI turned off as having no CI', async () => {
    const run = await runOf('web');
    const quiet = {
      ...web,
      file: ProjectFile.parse({
        project: { name: 'web' },
        repositories: [{ url: 'https://github.com/octo/web.git', ci: false }],
      }),
    };
    const project = projectOf({ ...context, projects: [quiet], forges: ['github'] });
    expect(await project({ runId: run, step: 'seen' })).toMatchObject({
      ok: true,
      value: { ci: 'none', checks: [] },
    });
  });

  test('freezes what the project sets for the mounted extensions, and nothing when it sets none', async () => {
    const run = await runOf('web');
    const extensions = { shots: { folder: 'app', pages: ['/a'] } };
    const set = { ...web, file: { ...web.file, extensions } };
    const read = (project: typeof web) =>
      projectOf({ ...context, projects: [project], forges: ['github'] })({
        runId: run,
        step: 'seen',
      });
    expect(await read(set)).toMatchObject({ ok: true, value: { extensions } });
    const none = await read(web);
    expect(none.ok && Object.keys(none.value)).not.toContain('extensions');
  });

  test('refuses a workspace with no forge, and two forges when the repository names none', async () => {
    const run = await runOf('web');
    const read = (forges: readonly string[]) =>
      projectOf({ ...context, projects: [web], forges })({
        runId: run,
        step: 'seen',
      });
    expect(await read([])).toMatchObject({
      ok: false,
      error: { code: 'error_forge_unresolved', retry: 'permanent' },
    });
    expect(await read(['github', 'gitlab'])).toMatchObject({
      ok: false,
      error: { code: 'error_repository_forge_unnamed', retry: 'permanent' },
    });
  });

  test('pushes through the forge mount the repository names, signed off when it asks, and refuses a name that is no forge', async () => {
    const run = await runOf('web');
    const named = (forge: string) => ({
      ...web,
      file: ProjectFile.parse({
        project: { name: 'web' },
        repositories: [
          { url: 'https://github.com/octo/web.git', forge, sign_off: true, labels: ['triaged'] },
        ],
      }),
    });
    const forges = ['github', 'github-public'];
    const read = (forge: string) =>
      projectOf({ ...context, projects: [named(forge)], forges })({
        runId: run,
        step: 'seen',
      });
    expect(await read('github-public')).toMatchObject({
      ok: true,
      value: { mount: 'github-public', signOff: true, labels: ['triaged'] },
    });
    expect(await read('gitlab')).toMatchObject({
      ok: false,
      error: { code: 'error_repository_forge_unknown', retry: 'permanent' },
    });
  });

  test('refuses a run whose project the workspace no longer has', async () => {
    const run = await runOf('gone');
    const project = projectOf({ ...context, projects: [web], forges: ['github'] });
    expect(await project({ runId: run, step: 'seen' })).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });
});

describe('the notify port', () => {
  test("queues a notice for people in the step's transaction, once per key", async () => {
    const run = await runOf('notifying');
    const notice = {
      kind: 'question' as const,
      card: { id: 'ENG-412', url: undefined, title: 'Invoices dated Jan 31', source: 'linear' },
      question: 'Should I try once more, or stop?',
    };
    for (const _attempt of [1, 2])
      await transaction(fresh.database, async (open) => {
        await notifyOf()(
          { runId: run, step: 'checked', transaction: open },
          notice,
          'question:blocked',
        );
        return ok(undefined);
      });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select(['subscriber', 'dedupe_key'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([{ subscriber: 'notifier', dedupe_key: `${run}:question:blocked` }]);
  });
});

describe("the notify port's reply to one person's own request", () => {
  test('queues a review done for the channel and for the person who asked for the run', async () => {
    const run = await runOf('reviewing');
    const name = `acme-${crypto.randomUUID()}`;
    const member = await fresh.database
      .insertInto('members')
      .values({
        identity: name,
        email: `${name}@example.com`,
        display_name: name,
        chat_user: 'U0ACME0001',
        chat_handle: 'acme',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await fresh.database
      .updateTable('runs')
      .set({ requested_by: member.id })
      .where('id', '=', run)
      .execute();
    const notice = {
      kind: 'review_done' as const,
      card: undefined,
      summary: 'Performed the requested review and fixes.',
      behalf: undefined,
      pulls: [],
      risk: undefined,
    };
    await transaction(fresh.database, async (open) => {
      await notifyOf()(
        { runId: run, step: 'revised', transaction: open },
        notice,
        'review_done:c1',
      );
      return ok(undefined);
    });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select(['subscriber', 'dedupe_key'])
      .where('run_id', '=', run)
      .execute();
    expect(rows.toSorted((left, right) => left.subscriber.localeCompare(right.subscriber))).toEqual(
      [
        { subscriber: 'notifier', dedupe_key: `${run}:review_done:c1` },
        { subscriber: `person:${member.id}:chat`, dedupe_key: `${run}:review_done:c1` },
      ],
    );
  });
});

describe('the told-ready port', () => {
  test("tells a ready notice of the run was queued, by the run's own key only, never one an older release queued for a draft", async () => {
    const run = await runOf('announcing');
    const other = await runOf('announcing');
    const told = async (): Promise<boolean> =>
      transaction(fresh.database, async (open) =>
        ok(await toldReadyOf()({ runId: run, step: 'merged', transaction: open })),
      ).then((result) => result.ok && result.value);
    expect(await told()).toBe(false);
    const queued = [
      { run: other, key: `${other}:pulls_ready` },
      { run, key: `${run}:review_done:c1` },
    ];
    for (const { run: of, key } of queued)
      await fresh.database
        .insertInto('outbox')
        .values({
          subscriber: 'notifier',
          run_id: of,
          dedupe_key: key,
          payload: '{}',
          max_attempts: 3,
        })
        .execute();
    expect(await told()).toBe(false);
    await fresh.database
      .insertInto('outbox')
      .values({
        subscriber: 'person:acme:chat',
        run_id: run,
        dedupe_key: `${run}:pulls_ready`,
        payload: '{"kind":"pulls_ready","draft":true}',
        max_attempts: 3,
      })
      .execute();
    expect(await told()).toBe(false);
    await fresh.database
      .insertInto('outbox')
      .values({
        subscriber: 'notifier',
        run_id: run,
        dedupe_key: `${run}:pulls_ready`,
        payload: '{}',
        max_attempts: 3,
      })
      .execute();
    expect(await told()).toBe(true);
  });
});

describe('the decide port', () => {
  test("keeps Edgar's answer for the run's wait once, in the step's transaction, across a replayed step", async () => {
    const run = await runOf('deciding');
    for (const _attempt of [1, 2])
      await transaction(fresh.database, async (open) => {
        await decideOf()(
          { runId: run, step: 'triaged', transaction: open },
          { waitStep: 'ask', optionId: 'close', count: 1 },
        );
        return ok(undefined);
      });
    const rows = await fresh.database
      .selectFrom('signals')
      .select(['name', 'dedupe_key', 'payload', 'sent_by'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([
      { name: 'ask', dedupe_key: 'edgar:ask:1', payload: { answer: 'close' }, sent_by: 'decide' },
    ]);
  });

  test('keeps nothing when the step that decided rolls back', async () => {
    const run = await runOf('rolled');
    const rolled = await transaction(fresh.database, async (open) => {
      await decideOf()(
        { runId: run, step: 'triaged', transaction: open },
        { waitStep: 'ask', optionId: 'close', count: 1 },
      );
      return err('rolled back');
    });
    expect(rolled.ok).toBe(false);
    const rows = await fresh.database
      .selectFrom('signals')
      .select('id')
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([]);
  });
});

describe('the hand-over port', () => {
  const url = 'https://github.com/octo/web/pull/7';
  const pushed = {
    repository: 'octo/web',
    number: 7,
    state: 'pushed' as const,
    url,
    head: 'e'.repeat(40),
    vetting: {
      untested: [],
      risk: 'low' as const,
      riskReason: 'Only a constant moved',
      verdict: 'ship' as const,
    },
  };

  /**
   * Inserts a run of a project that holds a pull request in a step's output, as a card run does once it opened one.
   * @param slug The project's slug.
   * @param columns The run's workflow and state.
   * @param held The pull request's link.
   * @returns The run id.
   */
  async function holding(
    slug: string,
    columns: {
      readonly workflow: string;
      readonly status: 'waiting' | 'running' | 'succeeded' | 'parked';
    },
    held: string,
  ): Promise<RunId> {
    const project = projects.get(slug) ?? seedProject(fresh.database, slug);
    projects.set(slug, project);
    const shape: RunColumns =
      columns.status === 'waiting'
        ? { waiting_on: 'signal', wake_at: new Date(Date.now() + 86_400_000) }
        : columns.status === 'succeeded'
          ? { finished_at: new Date() }
          : columns.status === 'parked'
            ? { park_reason: 'crashed too often' }
            : {};
    const run = runIdSchema.parse(
      await seedRun(fresh.database, await project, { ...columns, ...shape }),
    );
    await seedStep(fresh.database, run, {
      name: 'opened',
      seq: 1,
      stage: 6,
      kind: 'local',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: { pull: { number: 7, url: held } },
    });
    return run;
  }

  /**
   * Hands the push over from a run, in its own transaction.
   * @param sender The run that pushed.
   * @returns Once handed over.
   */
  async function handOver(sender: RunId): Promise<void> {
    await transaction(fresh.database, async (open) => {
      await handOverOf()({ runId: sender, step: 'handed', transaction: open }, pushed);
      return ok(undefined);
    });
  }

  /**
   * Reads the signals the hand-over kept on some runs.
   * @param runs The runs.
   * @returns Their run, name, dedupe key, payload and sender.
   */
  async function signalsOn(runs: readonly RunId[]) {
    return fresh.database
      .selectFrom('signals')
      .select(['run_id', 'name', 'dedupe_key', 'payload', 'sent_by'])
      .where('run_id', 'in', runs)
      .execute();
  }

  test('keeps one merge-wait signal on the unfinished card run that holds the pull request, per pushed head, across a replayed step', async () => {
    const parent = await holding('handing', { workflow: cardWorkflow, status: 'waiting' }, url);
    const revision = await holding('handing', { workflow: 'card.revise', status: 'running' }, url);
    await handOver(revision);
    await handOver(revision);
    expect(await signalsOn([parent, revision])).toEqual([
      {
        run_id: parent,
        name: 'pull.closed',
        dedupe_key: `7:pushed:${'e'.repeat(40)}`,
        payload: pushed,
        sent_by: 'hand-over',
      },
    ]);
  });

  test("keeps nothing for a person's pull request, which no card run holds, nor on a card run that ended or holds another", async () => {
    const ended = await holding(
      'handing-person',
      { workflow: cardWorkflow, status: 'succeeded' },
      url,
    );
    const other = await holding(
      'handing-person',
      { workflow: cardWorkflow, status: 'waiting' },
      'https://github.com/octo/web/pull/8',
    );
    const review = await holding(
      'handing-person',
      { workflow: 'pr.review', status: 'running' },
      url,
    );
    await handOver(review);
    expect(await signalsOn([ended, other, review])).toEqual([]);
  });

  /**
   * Claims the pull request's branch for a review's push, in its own transaction.
   * @param review The review's run.
   * @returns Whether the branch is free, claimed or busy.
   */
  async function claim(review: RunId) {
    const claimed = await transaction(fresh.database, async (open) =>
      ok(await claimWriterOf()({ runId: review, step: 'writer', transaction: open }, url)),
    );
    if (!claimed.ok) throw new Error('the branch could not be claimed');
    return claimed.value;
  }

  test("claims the branch of the card run that rests holding the pull request for a review, finds it busy while that run works, and free on a person's pull request", async () => {
    const parent = await holding('claiming', { workflow: cardWorkflow, status: 'waiting' }, url);
    await fresh.database
      .updateTable('runs')
      .set({ wait_signal: 'pull.closed' })
      .where('id', '=', parent)
      .execute();
    const review = await holding('claiming', { workflow: 'pr.review', status: 'running' }, url);
    expect(await claim(review)).toBe('claimed');
    expect(await signalsOn([parent])).toEqual([
      {
        run_id: parent,
        name: 'pull.writer',
        dedupe_key: `${review}:1`,
        payload: { runId: review },
        sent_by: 'writer',
      },
    ]);
    await holding('claiming-busy', { workflow: cardWorkflow, status: 'running' }, url);
    const waiting = await holding(
      'claiming-busy',
      { workflow: 'pr.review', status: 'running' },
      url,
    );
    expect(await claim(waiting)).toBe('opener');
    const person = await holding(
      'claiming-person',
      { workflow: 'pr.review', status: 'running' },
      url,
    );
    expect(await claim(person)).toBe('free');
  });

  test('tells a pull request held for pictures by an unfinished card run, never by a parked one whose outcome is unknown', async () => {
    const held = async (review: RunId) => {
      const read = await pullHeldOf(fresh.database)({ runId: review, step: 'collect' }, url);
      if (!read.ok) throw new Error('the holder could not be read');
      return read.value;
    };
    await holding('held-waiting', { workflow: cardWorkflow, status: 'waiting' }, url);
    expect(
      await held(await holding('held-waiting', { workflow: 'pr.review', status: 'running' }, url)),
    ).toBe(true);
    await holding('held-parked', { workflow: cardWorkflow, status: 'parked' }, url);
    expect(
      await held(await holding('held-parked', { workflow: 'pr.review', status: 'running' }, url)),
    ).toBe(false);
  });

  test('keeps nothing on a card run of another project that holds a pull request at the same link', async () => {
    const elsewhere = await holding(
      'handing-a',
      { workflow: cardWorkflow, status: 'waiting' },
      url,
    );
    const revision = await holding(
      'handing-b',
      { workflow: 'card.revise', status: 'running' },
      url,
    );
    await handOver(revision);
    expect(await signalsOn([elsewhere])).toEqual([]);
  });
});

describe('the unfinished port', () => {
  test("tells whoever asked for the run why, in the step's transaction and once, by email when they linked no chat account, and no channel", async () => {
    const run = await runOf('unfinished');
    const member = await fresh.database
      .insertInto('members')
      .values({ identity: 'asker', email: 'asker@example.com', display_name: 'asker' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await fresh.database
      .updateTable('runs')
      .set({ requested_by: member.id })
      .where('id', '=', run)
      .execute();
    for (const _attempt of [1, 2])
      await transaction(fresh.database, async (open) => {
        const step = { runId: run, step: 'replied', transaction: open };
        await unfinishedOf()(step, 'I pushed nothing.');
        return ok(undefined);
      });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select(['subscriber', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toMatchObject([
      {
        subscriber: `person:${member.id}:email`,
        payload: { kind: 'ended', outcome: 'stopped', text: 'I pushed nothing.' },
      },
    ]);
  });
});

describe('the ask port', () => {
  test("records the question in the step's transaction, with no recommendation", async () => {
    const run = await runOf('asking');
    const question = {
      waitStep: 'park',
      prompt: 'The review loop is stuck. What next?',
      options: [
        { optionId: 'one_more_round', label: 'One more round' },
        { optionId: 'stop', label: 'Stop' },
      ],
    };
    await transaction(fresh.database, async (open) => {
      await askOf()({ runId: run, step: 'decided', transaction: open }, question);
      return ok(undefined);
    });
    const rows = await fresh.database
      .selectFrom('questions')
      .select(['wait_step', 'prompt', 'options', 'recommendation'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([
      {
        wait_step: 'park',
        prompt: 'The review loop is stuck. What next?',
        options: question.options,
        recommendation: null,
      },
    ]);
  });

  test('records the answer Edgar recommends beside the question', async () => {
    const run = await runOf('advised');
    const question = {
      waitStep: 'hold',
      prompt: 'I found a risk. Should I open the pull request anyway, or stop?',
      options: [
        { optionId: 'ship', label: 'Ship as it is' },
        { optionId: 'stop', label: 'Stop' },
      ],
      recommendation: 'stop',
    };
    await transaction(fresh.database, async (open) => {
      await askOf()({ runId: run, step: 'vetted', transaction: open }, question);
      return ok(undefined);
    });
    const rows = await fresh.database
      .selectFrom('questions')
      .select(['wait_step', 'recommendation'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([{ wait_step: 'hold', recommendation: 'stop' }]);
  });

  test('records nothing when the step rolls back', async () => {
    const run = await runOf('rolled');
    const question = { waitStep: 'blocked', prompt: 'Try again?', options: [] };
    await transaction(fresh.database, async (open) => {
      await askOf()({ runId: run, step: 'checked', transaction: open }, question);
      return err('rolled back');
    });
    const rows = await fresh.database
      .selectFrom('questions')
      .select('id')
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([]);
  });
});

describe('the owe port', () => {
  const write: OwedWrite = {
    operationId: 'f'.repeat(32),
    target: upstreamId.parse('WEB-1'),
    slot: 'reaction:seen',
    desired: 'eyes',
    queuedAt: new Date('2026-01-01T00:00:00Z'),
  };

  /**
   * Owes the write for a run whose settings name a tracker, and reads back what was owed.
   * @param settings The run's settings.
   * @returns The run's owed writes.
   */
  async function owedFor(settings: JsonValue, to?: 'source'): Promise<readonly unknown[]> {
    const run = await runOf('owing');
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb(settings) })
      .where('id', '=', run)
      .execute();
    await transaction(fresh.database, async (open) => {
      await oweOf()({ runId: run, step: 'seen', transaction: open }, write, to);
      return ok(undefined);
    });
    return fresh.database
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'slot', 'desired', 'run_id'])
      .where('run_id', '=', run)
      .execute();
  }

  test("owes the write to the run's tracker in the step's transaction", async () => {
    const owed = await owedFor({ mode: 'feeder_team', feed: 'cards', tracker: 'linear' });
    expect(owed).toMatchObject([
      { extension: 'linear', target: 'WEB-1', slot: 'reaction:seen', desired: 'eyes' },
    ]);
  });

  test('owes the write to the card Edgar filed for the run on its tracker, when it filed one', async () => {
    const card = cardIdOf('owing:aikido:finding-1');
    const owed = await owedFor({ mode: 'feeder_team', feed: 'cards', tracker: 'linear', card });
    expect(owed).toMatchObject([{ extension: 'linear', target: card, slot: 'reaction:seen' }]);
  });

  test('owes nothing for a run that writes back nowhere', async () => {
    expect(await owedFor({ mode: 'feeder_team', feed: 'cards', tracker: 'none' })).toEqual([]);
    expect(await owedFor({ mode: 'manual' })).toEqual([]);
  });

  test("owes a write to the source on the mount of the run's feed, whatever its tracker", async () => {
    await runOf('owing');
    const project = await projects.get('owing');
    if (project === undefined) throw new Error('runOf did not seed the project');
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: 'github',
        name: 'issues',
        settings: jsonb({}),
        poll_seconds: 60,
      })
      .execute();
    const settings = { mode: 'feeder_team', feed: 'issues', tracker: 'none' };
    expect(await owedFor(settings, 'source')).toMatchObject([
      { extension: 'github', target: 'WEB-1', slot: 'reaction:seen' },
    ]);
    expect(await owedFor({ ...settings, tracker: 'linear' }, 'source')).toMatchObject([
      { extension: 'github' },
    ]);
    expect(await owedFor({ ...settings, feed: 'gone' }, 'source')).toEqual([]);
    expect(await owedFor({ mode: 'manual' }, 'source')).toEqual([]);
  });
});

describe('the owe port for a move', () => {
  /**
   * Owes a move to a stage for a run of a feed with the given settings, and reads back what was owed.
   * @param settings The feed's settings.
   * @param stage The stage the flow moves the card to.
   * @returns The run's owed writes.
   */
  async function movedFor(settings: JsonValue, stage: string): Promise<readonly unknown[]> {
    const run = await runOf('moving');
    const project = await projects.get('moving');
    if (project === undefined) throw new Error('runOf did not seed the project');
    await asOwner(fresh.database, (open) =>
      open.deleteFrom('feeds').where('project_id', '=', project).execute(),
    );
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: 'linear',
        name: 'cards',
        settings: jsonb(settings),
        poll_seconds: 60,
      })
      .execute();
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb({ mode: 'feeder_team', feed: 'cards', tracker: 'none' }) })
      .where('id', '=', run)
      .execute();
    const write: OwedWrite = {
      operationId: 'e'.repeat(32),
      target: upstreamId.parse('WEB-2'),
      slot: 'status',
      desired: stage,
      queuedAt: new Date('2026-01-01T00:00:00Z'),
    };
    await transaction(fresh.database, async (open) => {
      await oweOf()({ runId: run, step: 'watch', transaction: open }, write, 'source');
      return ok(undefined);
    });
    return fresh.database
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'slot', 'desired'])
      .where('run_id', '=', run)
      .execute();
  }

  const statuses = {
    working: 'In Progress',
    review: 'In Review',
    waiting: 'Waiting',
    testing: 'In Testing',
  };

  test.each([
    [
      'working',
      {
        state: 'In Progress',
        ahead: ['In Review', 'In Testing'],
        behind: ['Waiting'],
        stage: 'working',
      },
    ],
    [
      'review',
      {
        state: 'In Review',
        ahead: ['In Testing'],
        behind: ['In Progress', 'Waiting'],
        stage: 'review',
      },
    ],
    [
      'waiting',
      {
        state: 'Waiting',
        ahead: ['In Testing'],
        behind: ['In Progress', 'In Review'],
        stage: 'waiting',
      },
    ],
    [
      'testing',
      {
        state: 'In Testing',
        ahead: [],
        behind: ['In Progress', 'In Review', 'Waiting'],
        stage: 'testing',
      },
    ],
  ])(
    "owes the feed's state for %s, with the states of the later and earlier stages",
    async (stage, move) => {
      const owed = await movedFor({ workflow: 'card.to-pr', tracker: 'none', statuses }, stage);
      expect(owed).toEqual([
        { extension: 'linear', target: 'WEB-2', slot: 'status', desired: JSON.stringify(move) },
      ]);
    },
  );

  test('owes nothing for a feed that sets no statuses, a stage it does not name, or a value that is not a stage', async () => {
    expect(await movedFor({ workflow: 'card.to-pr', tracker: 'none' }, 'working')).toEqual([]);
    expect(await movedFor({ workflow: 'card.to-pr', tracker: 'none', statuses }, 'done')).toEqual(
      [],
    );
    expect(
      await movedFor({ workflow: 'card.to-pr', tracker: 'none', statuses }, 'In Progress'),
    ).toEqual([]);
  });
});

describe('the owe port for a move that hands the card over', () => {
  const statuses = { working: 'In Progress', review: 'In Review', waiting: 'Waiting' };

  /** Who asked for a run: their email, and whether they left the workspace. */
  interface Requester {
    readonly email: string;
    readonly left?: boolean;
  }

  /** How a run to hand a card over for is set up: who asked for it, its feed's settings, and whether a machine wrote its item. */
  interface Handing {
    readonly requester?: Requester;
    readonly feed?: JsonValue;
    readonly machine?: boolean;
  }

  /**
   * Inserts a run of a Linear feed, asked for by a member when one is named.
   * @param handing Who asked for the run, its feed's settings, and whether a machine wrote its item.
   * @returns The run.
   */
  async function handingRun(handing: Handing): Promise<RunId> {
    const joined = new Date('2026-01-01T00:00:00Z');
    const { requester } = handing;
    const member =
      requester === undefined
        ? undefined
        : await fresh.database
            .insertInto('members')
            .values({
              identity: crypto.randomUUID(),
              email: requester.email,
              display_name: 'Ana',
              created_at: joined,
              archived_at: requester.left === true ? joined : null,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
    const project = await seedProject(fresh.database, `handing-${crypto.randomUUID()}`);
    const feed = handing.feed ?? { workflow: 'card.to-pr', tracker: 'none', statuses };
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: 'linear',
        name: 'cards',
        settings: jsonb(feed),
        poll_seconds: 60,
      })
      .execute();
    const author = handing.machine === true ? 'finding:acme-scanner:1' : 'person-1';
    const settings = {
      mode: 'feeder_team',
      feed: 'cards',
      tracker: 'none',
      intake: { author: { id: author } },
    };
    const run = await seedRun(fresh.database, project, {
      requested_by: member?.id ?? null,
      settings,
    });
    return runIdSchema.parse(run);
  }

  /**
   * Owes a move for a run of a Linear feed on a card that may already hold owed writes, and reads back the card's owed status: its state and the assignee the move carries.
   * @param desired The flow's status write: a stage, or a stage and who the card goes to.
   * @param handing Who asked for the run, its feed's settings, and whether a machine wrote its item.
   * @param before The owed writes the card already holds, by slot.
   * @returns The run and the card's owed state and assignee.
   */
  async function handed(
    desired: string,
    handing: Handing = {},
    before: readonly { readonly slot: string; readonly desired: string }[] = [],
  ): Promise<{ readonly run: RunId; readonly owed: Readonly<Record<string, unknown>> }> {
    const run = await handingRun(handing);
    const target = `CARD-${crypto.randomUUID()}`;
    for (const owed of before)
      await fresh.database
        .insertInto('owed_writes')
        .values({
          extension: 'linear',
          target,
          slot: owed.slot,
          desired: jsonb(owed.desired),
          run_id: run,
        })
        .execute();
    const write: OwedWrite = {
      operationId: 'e'.repeat(32),
      target: upstreamId.parse(target),
      slot: 'status',
      desired,
      queuedAt: new Date('2026-01-01T00:00:00Z'),
    };
    await transaction(fresh.database, async (open) => {
      await oweOf()({ runId: run, step: 'asked', transaction: open }, write, 'source');
      return ok(undefined);
    });
    const row = await fresh.database
      .selectFrom('owed_writes')
      .select('desired')
      .where('target', '=', target)
      .where('slot', '=', 'status')
      .executeTakeFirst();
    const shown = z.object({ state: z.string(), assignee: z.string().optional() });
    const status =
      row === undefined ? undefined : shown.parse(JSON.parse(z.string().parse(row.desired)));
    const owed =
      status === undefined
        ? {}
        : {
            status: status.state,
            ...(status.assignee === undefined ? {} : { assignee: status.assignee }),
          };
    return { run, owed };
  }

  /**
   * The flow's status write for a move that hands the card over.
   * @param stage The stage.
   * @param assignee Who the card goes to.
   * @returns The desired value.
   */
  function move(stage: string, assignee: string): string {
    return JSON.stringify({ stage, assignee });
  }

  /**
   * An earlier owed move on the card that handed it to a person.
   * @param email The person's email.
   * @returns The owed write.
   */
  function handedTo(email: string): { readonly slot: string; readonly desired: string } {
    const desired = JSON.stringify({
      state: 'Waiting',
      ahead: [],
      behind: [],
      stage: 'waiting',
      assignee: `person:${email}`,
    });
    return { slot: 'status', desired };
  }

  /**
   * Reads why a run's card kept its assignee, as the run's own journal says it.
   * @param run The run.
   * @returns The reasons, oldest first.
   */
  async function skipsOf(run: RunId): Promise<readonly string[]> {
    const rows = await fresh.database
      .selectFrom('step_events')
      .select('data')
      .where('run_id', '=', run)
      .where('type', '=', 'delivery_skipped')
      .orderBy('n')
      .execute();
    return rows.map((row) => z.object({ reason: z.string() }).parse(row.data).reason);
  }

  test('moves the card to waiting and hands it to the member who asked for the run, in the same write', async () => {
    const { owed } = await handed(move('waiting', 'requester'), {
      requester: { email: 'ana@acme.dev' },
    });
    expect(owed).toEqual({ status: 'Waiting', assignee: 'person:ana@acme.dev' });
  });

  test("leaves the assignee alone when nobody known asked for the run, and says why on the run's own journal", async () => {
    const { run, owed } = await handed(move('waiting', 'requester'));
    expect(owed).toEqual({ status: 'Waiting' });
    expect(await skipsOf(run)).toEqual(['no member to hand the card to']);
  });

  test('never hands the card to a person who left the workspace', async () => {
    const left = { email: 'gone@acme.dev', left: true };
    expect((await handed(move('waiting', 'requester'), { requester: left })).owed).toEqual({
      status: 'Waiting',
    });
    expect(
      (await handed(move('waiting', 'requester-or-nobody'), { requester: left })).owed,
    ).toEqual({
      status: 'Waiting',
      assignee: 'none',
    });
  });

  test("hands a stopped run's card to the member who asked, or to nobody when none did", async () => {
    const stopped = move('waiting', 'requester-or-nobody');
    expect((await handed(stopped, { requester: { email: 'bo@acme.dev' } })).owed).toEqual({
      status: 'Waiting',
      assignee: 'person:bo@acme.dev',
    });
    expect((await handed(stopped)).owed).toEqual({ status: 'Waiting', assignee: 'none' });
  });

  test("never takes a machine finding's card from its assignee when nobody asked for the run", async () => {
    const { run, owed } = await handed(move('waiting', 'requester-or-nobody'), { machine: true });
    expect(owed).toEqual({ status: 'Waiting' });
    expect(await skipsOf(run)).toEqual(['no member to hand the card to']);
  });

  test.each([
    ['a retry or a reply starts working', 'working', 'In Progress'],
    ['a revision goes back to review', 'review', 'In Review'],
  ])(
    'hands the card back to Edgar when %s on a card an EDGAR run handed to a person, only while that person still has it',
    async (_case, stage, state) => {
      const { owed } = await handed(move(stage, 'edgar'), {}, [handedTo('ana@acme.dev')]);
      expect(owed).toEqual({ status: state, assignee: 'back:ana@acme.dev' });
    },
  );

  test('leaves the assignee alone on a move back to Edgar when no EDGAR run handed the card to a person', async () => {
    expect((await handed(move('working', 'edgar'))).owed).toEqual({ status: 'In Progress' });
    const adopted = { slot: 'assignee', desired: 'self' };
    expect((await handed(move('working', 'edgar'), {}, [adopted])).owed).toEqual({
      status: 'In Progress',
    });
    const back = JSON.stringify({
      state: 'In Progress',
      ahead: [],
      behind: [],
      stage: 'working',
      assignee: 'back:ana@acme.dev',
    });
    expect(
      (await handed(move('working', 'edgar'), {}, [{ slot: 'status', desired: back }])).owed,
    ).toEqual({
      status: 'In Progress',
    });
  });

  test('changes neither state nor assignee on a feed that names no state for the stage', async () => {
    const feed = { workflow: 'card.to-pr', tracker: 'none', statuses: { working: 'In Progress' } };
    const { owed } = await handed(move('waiting', 'requester'), {
      requester: { email: 'cy@acme.dev' },
      feed,
    });
    expect(owed).toEqual({});
  });
});

describe('the owe port for a move of a filed card', () => {
  /**
   * Owes a move to working for a run of a scanner feed whose card Edgar filed on the board, with the given feeds, and reads back what was owed.
   * @param feeds The project's feeds: mount, name and settings.
   * @param author Who wrote the run's item: a person by default.
   * @returns The run's owed writes.
   */
  async function filedMove(
    feeds: readonly {
      readonly extension: string;
      readonly name: string;
      readonly settings: JsonValue;
    }[],
    author: string = 'person-1',
  ): Promise<readonly unknown[]> {
    const run = await runOf('filing');
    const project = await projects.get('filing');
    if (project === undefined) throw new Error('runOf did not seed the project');
    await asOwner(fresh.database, (open) =>
      open.deleteFrom('feeds').where('project_id', '=', project).execute(),
    );
    for (const feed of feeds)
      await fresh.database
        .insertInto('feeds')
        .values({ project_id: project, ...feed, settings: jsonb(feed.settings), poll_seconds: 60 })
        .execute();
    const card = cardIdOf('filing:scanner:finding-1');
    const settings = {
      mode: 'feeder_team',
      feed: 'scanner',
      tracker: 'board',
      card,
      intake: { author: { id: author } },
    };
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb(settings) })
      .where('id', '=', run)
      .execute();
    const write: OwedWrite = {
      operationId: 'd'.repeat(32),
      target: upstreamId.parse('finding-1'),
      slot: 'status',
      desired: 'working',
      queuedAt: new Date('2026-01-01T00:00:00Z'),
    };
    await transaction(fresh.database, async (open) => {
      await oweOf()({ runId: run, step: 'seen', transaction: open }, write, 'source');
      return ok(undefined);
    });
    return fresh.database
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'slot', 'desired'])
      .where('run_id', '=', run)
      .execute();
  }

  const board = {
    extension: 'board',
    name: 'team-cards',
    settings: { statuses: { working: 'Doing', review: 'Checking' } },
  };
  const card = cardIdOf('filing:scanner:finding-1');

  test("moves the filed card on the board by the states the project's feed of the board names", async () => {
    const owed = await filedMove([{ extension: 'scanner', name: 'scanner', settings: {} }, board]);
    expect(owed).toEqual([
      {
        extension: 'board',
        target: card,
        slot: 'status',
        desired: JSON.stringify({
          state: 'Doing',
          ahead: ['Checking'],
          behind: [],
          stage: 'working',
        }),
      },
    ]);
  });

  test("moves a person's item on its own mount by its feed's states, and its filed card by the board's", async () => {
    const own = {
      extension: 'scanner',
      name: 'scanner',
      settings: { statuses: { working: 'Started' } },
    };
    const owed = await filedMove([own, board]);
    const sorted = [...owed].toSorted((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
    expect(sorted).toEqual([
      {
        extension: 'board',
        target: card,
        slot: 'status',
        desired: JSON.stringify({
          state: 'Doing',
          ahead: ['Checking'],
          behind: [],
          stage: 'working',
        }),
      },
      {
        extension: 'scanner',
        target: 'finding-1',
        slot: 'status',
        desired: JSON.stringify({ state: 'Started', ahead: [], behind: [], stage: 'working' }),
      },
    ]);
  });

  test("moves a machine's filed card by the board's states, and by its own feed's only when the board names none", async () => {
    const own = {
      extension: 'scanner',
      name: 'scanner',
      settings: { statuses: { working: 'Started' } },
    };
    const machine = 'finding:scanner-1';
    expect(await filedMove([own, board], machine)).toMatchObject([
      {
        extension: 'board',
        target: card,
        desired: JSON.stringify({
          state: 'Doing',
          ahead: ['Checking'],
          behind: [],
          stage: 'working',
        }),
      },
    ]);
    expect(await filedMove([own, { ...board, settings: {} }], machine)).toMatchObject([
      {
        extension: 'board',
        target: card,
        desired: JSON.stringify({ state: 'Started', ahead: [], behind: [], stage: 'working' }),
      },
    ]);
  });

  test('moves the filed card by the feeder of the board that names states, when another feeder of it names none', async () => {
    const newer = { extension: 'board', name: 'board-newer', settings: {} };
    const owed = await filedMove([
      { extension: 'scanner', name: 'scanner', settings: {} },
      board,
      newer,
    ]);
    expect(owed).toMatchObject([{ extension: 'board', target: card, slot: 'status' }]);
  });

  test('moves nothing when neither feed names a state for the stage', async () => {
    const plain = { ...board, settings: {} };
    expect(
      await filedMove([{ extension: 'scanner', name: 'scanner', settings: {} }, plain]),
    ).toEqual([]);
  });
});

describe('the comment port', () => {
  /**
   * Owes a reply in a run's step transaction, as many times as asked.
   * @param key The reply's key.
   * @param texts The reply's text each time it is owed.
   * @param mount The mount the comment was written on.
   * @returns The run's owed writes.
   */
  async function replied(
    key: string,
    texts: readonly string[],
    mount = 'linear-cards',
  ): Promise<readonly unknown[]> {
    const run = await runOf('replying');
    for (const text of texts)
      await transaction(fresh.database, async (open) => {
        await commentOf()(
          { runId: run, step: 'answered', transaction: open },
          {
            key,
            item: {
              mount,
              upstreamId: upstreamId.parse('WEB-1'),
              url: 'https://linear.app/team/issue/WEB-1',
            },
            parentId: 'c-1',
            text,
            queuedAt: new Date('2026-11-28T00:00:00Z'),
          },
        );
        return ok(undefined);
      });
    return fresh.database
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'slot', 'desired', 'parent_id', 'version'])
      .where('run_id', '=', run)
      .execute();
  }

  test("owes the reply on the comment's own item, under the comment it answers", async () => {
    expect(await replied('reply:c-2', ['Yes.'])).toEqual([
      {
        extension: 'linear-cards',
        target: 'WEB-1',
        slot: 'comment:reply:c-2',
        desired: 'Yes.',
        parent_id: 'c-1',
        version: 1,
      },
    ]);
  });

  test('owes nothing for a chat message, whose answer the run itself keeps', async () => {
    expect(await replied('reply:ui:m-1', ['Yes.'], 'ui')).toEqual([]);
  });

  test('owes the answer of an ask heard on a chat channel to that channel once, with its card and verdict', async () => {
    const run = await runOf('replying');
    const chat = upstreamId.parse('0195f0a0-0000-7000-8000-0000000000d1');
    const card = { key: 'chat:C0ASKS00001:1.2', title: 'Fix the login', body: 'Fix it.' };
    const channel = { thread: 'C0ASKS00001:1.2', card, work: true };
    for (const text of ['Filing it.', 'Filing it again.'])
      await transaction(fresh.database, async (open) => {
        await commentOf()(
          { runId: run, step: 'answered', transaction: open },
          {
            key: 'reply:ui:m-9',
            item: { mount: 'ui', upstreamId: chat, url: `/chat?thread=${chat}` },
            parentId: 'ui:m-9',
            text,
            queuedAt: new Date('2026-11-28T00:00:00Z'),
            channel,
          },
        );
        return ok(undefined);
      });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select(['subscriber', 'dedupe_key', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([
      {
        subscriber: askSubscriber,
        dedupe_key: 'reply:ui:m-9',
        payload: { thread: channel.thread, chat, text: 'Filing it.', work: true, card },
      },
    ]);
  });

  test('keeps one reply when the same key is owed again', async () => {
    expect(await replied('reply:c-3', ['Yes.', 'Yes, on main.'])).toEqual([
      {
        extension: 'linear-cards',
        target: 'WEB-1',
        slot: 'comment:reply:c-3',
        desired: 'Yes, on main.',
        parent_id: 'c-1',
        version: 2,
      },
    ]);
  });
});

describe('the parent port', () => {
  test("reads the revised run's stored opened input", async () => {
    const parent = await runOf('revising');
    const child = await runOf('revising');
    await stepOf(parent, {
      name: 'opened',
      seq: 12,
      iteration: 0,
      input: { branch: 'edgar/web-1' },
    });
    expect(await parentOf(fresh.database)({ runId: child, step: 'taken' }, parent)).toEqual({
      ok: true,
      value: { branch: 'edgar/web-1' },
    });
  });

  test("reads the verdict the revised run keeps now, from its newest step that holds one, so a later revision's left-open list counts", async () => {
    const parent = await runOf('revising');
    const child = await runOf('revising');
    const first = { verdict: 'ship', untested: [] };
    const now = {
      verdict: 'hold',
      untested: [{ what: 'A', why: 'B' }],
      leftOpen: [{ what: 'A', why: 'B' }],
    };
    await stepOf(parent, {
      name: 'opened',
      seq: 12,
      iteration: 0,
      input: { branch: 'edgar/web-1', vetting: first },
    });
    await stepOf(parent, {
      name: 'merge',
      seq: 20,
      iteration: 0,
      input: { branch: 'edgar/web-1', vetting: { verdict: 'ship', untested: [] } },
    });
    await stepOf(parent, {
      name: 'merge',
      seq: 31,
      iteration: 1,
      input: { branch: 'edgar/web-1', vetting: now },
    });
    await stepOf(parent, {
      name: 'merged',
      seq: 32,
      iteration: 1,
      input: { branch: 'edgar/web-1' },
    });
    expect(await parentOf(fresh.database)({ runId: child, step: 'taken' }, parent)).toEqual({
      ok: true,
      value: { branch: 'edgar/web-1', vetting: now },
    });
  });

  test('says nobody was told of the pull request while its newest state or merge wait keeps it unannounced, and no longer once a merge wait stops asking', async () => {
    const parent = await runOf('revising');
    const child = await runOf('revising');
    const read = async () => {
      const found = await parentOf(fresh.database)({ runId: child, step: 'taken' }, parent);
      return found.ok ? found.value : found.error.retry;
    };
    const watch = { mount: 'github', repository: 'acme/web', number: 7 };
    await stepOf(parent, { name: 'opened', seq: 12, iteration: 0, input: { branch: 'b' } });
    const opened = await read();
    await stepOf(parent, {
      name: 'ci-1',
      seq: 14,
      iteration: 0,
      input: { branch: 'b', unannounced: true },
    });
    const drafted = await read();
    await stepOf(parent, {
      name: 'merge',
      seq: 20,
      iteration: 0,
      input: { ...watch, announce: true },
    });
    const waiting = await read();
    await stepOf(parent, { name: 'merge', seq: 31, iteration: 1, input: watch });
    const announced = await read();
    expect([opened, drafted, waiting, announced]).toEqual([
      { branch: 'b' },
      { branch: 'b', unannounced: true },
      { branch: 'b', unannounced: true },
      { branch: 'b' },
    ]);
  });

  test('refuses a run that never opened a pull request, or is not a run id, for good', async () => {
    const parent = await runOf('revising');
    const child = await runOf('revising');
    const read = parentOf(fresh.database);
    expect([
      await read({ runId: child, step: 'taken' }, parent),
      await read({ runId: child, step: 'taken' }, 'run-1'),
    ]).toMatchObject([
      { ok: false, error: { code: 'error_step_input_missing', retry: 'permanent' } },
      { ok: false, error: { code: 'error_step_input_missing', retry: 'permanent' } },
    ]);
  });
});

/**
 * Inserts a run of a workflow on an item in a project, inserting the project the first time its slug is named.
 * @param slug The project's slug.
 * @param workflow The run's workflow.
 * @param columns The item and when the run was made.
 * @returns The run id.
 */
async function itemRunOf(
  slug: string,
  workflow: string,
  columns: { readonly ticket: string; readonly created_at: Date },
): Promise<RunId> {
  const project = projects.get(slug) ?? seedProject(fresh.database, slug);
  projects.set(slug, project);
  const run = runIdSchema.parse(await seedRun(fresh.database, await project, columns));
  await fresh.database.updateTable('runs').set({ workflow }).where('id', '=', run).execute();
  return run;
}

describe('the reviewed port', () => {
  test("reads the review of the newest run of the workflow on the item in the asker's project, from its latest step that holds one", async () => {
    const ticket = 'octo/web#7';
    const old = await itemRunOf('reviewed', 'pr.review', {
      ticket,
      created_at: new Date('2026-01-01T10:00:00Z'),
    });
    const newest = await itemRunOf('reviewed', 'pr.review', {
      ticket,
      created_at: new Date('2026-01-02T10:00:00Z'),
    });
    const other = await itemRunOf('reviewing-elsewhere', 'pr.review', {
      ticket,
      created_at: new Date('2026-01-03T10:00:00Z'),
    });
    const asker = await itemRunOf('reviewed', 'card.answer', {
      ticket,
      created_at: new Date('2026-01-04T10:00:00Z'),
    });
    await stepOf(old, { name: 'offered', seq: 15, iteration: 3, input: { review: { id: 'old' } } });
    await stepOf(other, { name: 'offered', seq: 15, iteration: 3, input: { review: { id: 'x' } } });
    await stepOf(newest, { name: 'noted', seq: 14, iteration: 1, input: { review: { id: 'r1' } } });
    await stepOf(newest, {
      name: 'offered',
      seq: 15,
      iteration: 1,
      input: { review: { id: 'r2' } },
    });
    await stepOf(newest, {
      name: 'discuss',
      seq: 17,
      iteration: 0,
      input: { review: { id: 'r0' } },
    });
    await stepOf(newest, { name: 'verify', seq: 3, iteration: 2, input: { checks: [] } });
    const read = reviewedOf(fresh.database);
    expect(await read({ runId: asker, step: 'heard' }, 'pr.review', ticket)).toEqual({
      ok: true,
      value: { review: { id: 'r2' } },
    });
    expect(await read({ runId: asker, step: 'heard' }, 'pr.review', 'octo/web#8')).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe('the others port', () => {
  /**
   * Seeds a feed of a project once, named after the mount it reads.
   * @param project The project id.
   * @param mount The mount, also the feed's name.
   * @returns Once seeded.
   */
  async function feedOn(project: string, mount: string): Promise<void> {
    const found = await fresh.database
      .selectFrom('feeds')
      .select('id')
      .where('project_id', '=', project)
      .where('name', '=', mount)
      .executeTakeFirst();
    if (found !== undefined) return;
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: mount,
        name: mount,
        settings: jsonb({}),
        poll_seconds: 60,
      })
      .execute();
  }

  /** The settings of a run whose card came from the `cards` feed and whose comments go back there. */
  const onCards = { feed: 'cards', tracker: 'cards' };

  /**
   * Seeds a card run of a project.
   * @param project The project id.
   * @param ticket The run's card.
   * @param columns The status, age, workflow and input that differ from an unfinished card run.
   * @returns The run id.
   */
  async function carded(
    project: string,
    ticket: string,
    columns: {
      readonly status?: 'running' | 'succeeded' | 'cancelled';
      readonly minutes?: number;
      readonly workflow?: string;
      readonly input?: JsonValue;
      readonly settings?: Readonly<Record<string, JsonValue>>;
    } = {},
  ): Promise<RunId> {
    await feedOn(project, 'cards');
    const run = await seedRun(fresh.database, project, {
      ticket,
      title: `Card ${ticket}`,
      settings: { ...onCards, ...columns.settings },
      status: columns.status ?? 'running',
      ...(columns.status === undefined || columns.status === 'running'
        ? {}
        : { finished_at: new Date() }),
      created_at: new Date(Date.now() - (columns.minutes ?? 0) * 60_000),
      input: columns.input ?? { item: { url: `https://tracker.example.com/${ticket}` } },
    });
    await fresh.database
      .updateTable('runs')
      .set({ workflow: columns.workflow ?? 'card.to-pr' })
      .where('id', '=', run)
      .execute();
    return runIdSchema.parse(run);
  }

  test("lists the project's other cards with an unfinished card run once each, newest first, by title and link", async () => {
    const project = await seedProject(fresh.database, 'others');
    const elsewhere = await seedProject(fresh.database, 'others-elsewhere');
    const asking = await carded(project, 'c-own');
    await carded(project, 'c-own', { minutes: 1 });
    await carded(project, 'c-old', { minutes: 30 });
    await carded(project, 'c-new', { minutes: 5 });
    await carded(project, 'c-new', { minutes: 20 });
    await carded(project, 'c-done', { status: 'succeeded' });
    await carded(project, 'c-stopped', { status: 'cancelled' });
    await carded(project, 'c-revise', { workflow: 'card.revise' });
    await carded(project, 'c-bare', { input: {} });
    await carded(elsewhere, 'c-away');
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: asking, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([
        { title: 'Card c-new', url: 'https://tracker.example.com/c-new' },
        { title: 'Card c-old', url: 'https://tracker.example.com/c-old' },
      ]),
    );
  });

  test('drops an earlier run once it parks, so a run waiting on it alone goes on at its next wake', async () => {
    const project = await seedProject(fresh.database, 'others-parked');
    const asking = await carded(project, 'p-own');
    const blocker = await carded(project, 'p-blocker', { minutes: 1 });
    const titles = async () => {
      const read = await transaction(fresh.database, async (open) =>
        ok(await othersOf()({ runId: asking, step: 'plan-overlap', transaction: open })),
      );
      return read.ok ? read.value.map((other) => other.title) : [];
    };
    expect(await titles()).toEqual(['Card p-blocker']);
    await moveTo(blocker, 'parked');
    expect(await titles()).toEqual([]);
  });

  test('drops an earlier run that failed or was cancelled, and keeps one waiting on a person or a merge', async () => {
    const project = await seedProject(fresh.database, 'others-moving');
    const asking = await carded(project, 'm-own');
    const moves: readonly Moved[] = ['person', 'merge', 'failed', 'cancelled'];
    for (const [index, to] of moves.entries())
      await moveTo(await carded(project, `m-${to}`, { minutes: index + 1 }), to);
    const read = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: asking, step: 'triage-wait', transaction: open })),
    );
    const titles = read.ok ? read.value.map((other) => other.title) : [];
    expect(titles).toEqual(['Card m-person', 'Card m-merge']);
  });

  test('also lists the cards of another project on the same repository, never of one on another repository', async () => {
    const project = await seedProject(fresh.database, 'others-shared');
    const sibling = await seedProject(fresh.database, 'others-sibling');
    const apart = await seedProject(fresh.database, 'others-apart');
    const asking = await carded(project, 's-own');
    await carded(sibling, 's-sibling', { minutes: 5 });
    await carded(apart, 's-apart', { minutes: 6 });
    const on = (name: string, url: string) => ({
      folder: `/w/projects/${name}`,
      file: ProjectFile.parse({ project: { name }, repositories: [{ url }] }),
    });
    const workers = 'https://github.com/octo/workers.git';
    const projects = [
      on('others-shared', workers),
      on('others-sibling', workers),
      on('others-apart', 'https://github.com/octo/web.git'),
    ];
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf(projects)({ runId: asking, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([{ title: 'Card s-sibling', url: 'https://tracker.example.com/s-sibling' }]),
    );
  });

  test("names a machine finding by the card filed for its run, and by its title alone before that, never by the finding's own link", async () => {
    const project = await seedProject(fresh.database, 'others-filed');
    const asking = await carded(project, 'n-own');
    const query = 'https://logs.example.com/query?project=web&q=severity%3DERROR';
    const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };
    const machine = { item: { url: query, key: 'LOG-9' } };
    await carded(project, 'n-filed', {
      minutes: 1,
      input: machine,
      settings: { source: 'logs', filed },
    });
    await carded(project, 'n-unfiled', {
      minutes: 2,
      input: machine,
      settings: { source: 'logs' },
    });
    const card = { url: 'https://tracker.example.com/issue/ENG-412', key: 'ENG-412' };
    await carded(project, 'n-person', { minutes: 3, input: { item: card } });
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: asking, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([
        { title: 'Card n-filed', ...filed },
        { title: 'Card n-unfiled' },
        { title: 'Card n-person', ...card },
      ]),
    );
    expect(JSON.stringify(listed)).not.toContain(query);
  });

  test('names another card by its key and link only to a run whose comments go to the mount that card lives on, so a private card never reaches a public issue', async () => {
    const project = await seedProject(fresh.database, 'others-public');
    await feedOn(project, 'issues');
    const filed = { key: 'ENG-5', url: 'https://board.example.com/issue/ENG-5' };
    const issue = 'https://issues.example.com/octo/web/issues/9';
    const onIssues = { feed: 'issues', tracker: 'issues' };
    await carded(project, 'p-private', {
      minutes: 3,
      settings: { feed: 'issues', tracker: 'board', filed },
    });
    await carded(project, 'p-issue', {
      minutes: 2,
      settings: onIssues,
      input: { item: { url: issue } },
    });
    await carded(project, 'p-card', { minutes: 1 });
    const seen = async (
      settings: { readonly feed: string; readonly tracker: string },
      minutes: number,
    ) => {
      const asking = await carded(project, `p-own-${settings.tracker}`, {
        settings,
        minutes,
      });
      return transaction(fresh.database, async (open) =>
        ok(await othersOf()({ runId: asking, step: 'seen', transaction: open })),
      );
    };
    expect(await seen(onIssues, 0.5)).toEqual(
      ok([
        { title: 'Card p-card' },
        { title: 'Card p-issue', url: issue },
        { title: 'Card p-private' },
      ]),
    );
    expect(await seen({ feed: 'issues', tracker: 'board' }, 0)).toEqual(
      ok([
        { title: 'Card p-own-issues' },
        { title: 'Card p-card' },
        { title: 'Card p-issue' },
        { title: 'Card p-private', ...filed },
      ]),
    );
  });

  test("lists the pull request a card's newest run opened, by its plan's title and link", async () => {
    const project = await seedProject(fresh.database, 'others-pulls');
    const asking = await carded(project, 'p-own');
    const opened = await carded(project, 'p-opened', { minutes: 1 });
    await carded(project, 'p-plain', { minutes: 5 });
    const pull = { number: 12, url: 'https://example.com/octo/web/pull/12' };
    for (const [seq, output] of [
      [
        0,
        {
          plan: { title: 'An older title' },
          pull: { ...pull, url: 'https://example.com/octo/web/pull/11' },
        },
      ],
      [1, { plan: { title: 'Submit the form once per click' }, pull }],
      [2, { plan: { title: 'No pull request yet' } }],
    ] as const) {
      const step = await seedStep(fresh.database, opened, { name: `step-${seq}`, seq, stage: 6 });
      await fresh.database
        .updateTable('steps')
        .set({ output: jsonb(output) })
        .where('id', '=', step)
        .execute();
    }
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: asking, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([
        {
          title: 'Card p-opened',
          url: 'https://tracker.example.com/p-opened',
          pull: { title: 'Submit the form once per click', url: pull.url },
        },
        { title: 'Card p-plain', url: 'https://tracker.example.com/p-plain' },
      ]),
    );
  });

  test("lists the pull requests the runs of the asking run's own card opened in its project, newest first, each ended only once no live run holds it, with the head Edgar last pushed to it, and no other card's", async () => {
    const project = await seedProject(fresh.database, 'family');
    const elsewhere = await seedProject(fresh.database, 'family-elsewhere');
    const asking = await carded(project, 'f-own');
    const earlier = await carded(project, 'f-own', { status: 'cancelled', minutes: 40 });
    const recurrence = {
      item: { url: 'https://tracker.example.com/f-own' },
      recurrenceOf: earlier,
    };
    const cameBack = await carded(project, 'f-own', {
      status: 'succeeded',
      minutes: 30,
      input: recurrence,
    });
    const live = await carded(project, 'f-own', { minutes: 20 });
    const other = await carded(project, 'f-other');
    const away = await carded(elsewhere, 'f-own');
    const pushed = { live: 'd'.repeat(40), cameBack: 'c'.repeat(40) };
    for (const [run, number, head] of [
      [earlier, 21, undefined],
      [other, 22, undefined],
      [away, 23, undefined],
      [cameBack, 24, undefined],
      [live, 25, pushed.live],
      [earlier, 26, undefined],
      [live, 26, undefined],
      [cameBack, 30, pushed.cameBack],
    ] as const) {
      const step = await seedStep(fresh.database, run, {
        name: `draft-${number}`,
        seq: number,
        stage: 6,
      });
      const url = `https://example.com/octo/web/pull/${number}`;
      const output = {
        ...(number === 30 ? {} : { pull: { number, url } }),
        ...(head === undefined ? {} : { head }),
      };
      await fresh.database
        .updateTable('steps')
        .set({ output: jsonb(output) })
        .where('id', '=', step)
        .execute();
    }
    const pull = (number: number, ended: boolean, head?: string) => ({
      number,
      url: `https://example.com/octo/web/pull/${number}`,
      ended,
      head,
    });
    expect(await familyOf(fresh.database)({ runId: asking, step: 'landed' })).toEqual(
      ok([
        pull(25, false, pushed.live),
        pull(26, false, pushed.live),
        pull(24, true, pushed.cameBack),
        pull(21, true),
      ]),
    );
  });

  test('lists the fix targets of every card a run carries and the paths its newest plan changes, so triage can end a duplicate', async () => {
    const project = await seedProject(fresh.database, 'others-targets');
    const asking = await carded(project, 't-own');
    const input = {
      item: { url: 'https://tracker.example.com/t-high', targets: ['web|openssl'] },
      riders: [{ targets: ['web|openssl', 'web|zlib'] }, {}],
    };
    const fixing = await carded(project, 't-high', { minutes: 1, input });
    for (const [seq, paths] of [
      [0, ['Dockerfile.old']],
      [1, ['Dockerfile', 'compose.yaml']],
    ] as const) {
      const step = await seedStep(fresh.database, fixing, { name: `plan-${seq}`, seq, stage: 3 });
      await fresh.database
        .updateTable('steps')
        .set({ output: jsonb({ plan: { title: 'Move openssl', paths: [...paths] } }) })
        .where('id', '=', step)
        .execute();
    }
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: asking, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([
        {
          title: 'Card t-high',
          url: 'https://tracker.example.com/t-high',
          targets: ['web|openssl', 'web|zlib'],
          paths: ['Dockerfile', 'compose.yaml'],
        },
      ]),
    );
  });

  test('lists only the cards whose run started before this one, so two runs of one ask filed twice never both stand down for each other', async () => {
    const project = await seedProject(fresh.database, 'others-twins');
    await feedOn(project, 'cards');
    const at = new Date(Date.now() - 60_000);
    const twins = [
      await seedRun(fresh.database, project, {
        ticket: 't-a',
        title: 'Card t-a',
        status: 'running',
        created_at: at,
        settings: onCards,
        input: { item: { url: 'https://tracker.example.com/t-a' } },
      }),
      await seedRun(fresh.database, project, {
        ticket: 't-b',
        title: 'Card t-b',
        status: 'running',
        created_at: at,
        settings: onCards,
        input: { item: { url: 'https://tracker.example.com/t-b' } },
      }),
    ].toSorted();
    await fresh.database
      .updateTable('runs')
      .set({ workflow: 'card.to-pr' })
      .where('id', 'in', twins)
      .execute();
    const listed = await Promise.all(
      twins.map((run) =>
        transaction(fresh.database, async (open) =>
          ok(await othersOf()({ runId: runIdSchema.parse(run), step: 'seen', transaction: open })),
        ),
      ),
    );
    const first = await fresh.database
      .selectFrom('runs')
      .select('title')
      .where('id', '=', twins[0] ?? '')
      .executeTakeFirstOrThrow();
    expect(listed).toEqual([
      ok([]),
      ok([{ title: first.title, url: `https://tracker.example.com/${first.title.slice(5)}` }]),
    ]);
  });

  test('never lists a replay to a real run, and shows a replay the cards its original saw when it started', async () => {
    const project = await seedProject(fresh.database, 'others-replays');
    const original = await carded(project, 'r-own', { minutes: 30, status: 'succeeded' });
    await carded(project, 'r-before', { minutes: 40 });
    await carded(project, 'r-after', { minutes: 10 });
    const replayed = await carded(project, 'r-replayed', { minutes: 5 });
    const replay = await carded(project, 'r-own');
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb({ ...onCards, replay: original }) })
      .where('id', 'in', [replay, replayed])
      .execute();
    const real = await carded(project, 'r-real');
    const [ofReal, ofReplay] = await Promise.all(
      [real, replay].map((run) =>
        transaction(fresh.database, async (open) =>
          ok(await othersOf()({ runId: run, step: 'seen', transaction: open })),
        ),
      ),
    );
    expect(ofReal).toEqual(
      ok([
        { title: 'Card r-after', url: 'https://tracker.example.com/r-after' },
        { title: 'Card r-before', url: 'https://tracker.example.com/r-before' },
      ]),
    );
    expect(ofReplay).toEqual(
      ok([{ title: 'Card r-before', url: 'https://tracker.example.com/r-before' }]),
    );
  });

  test('shows a replay whose original is gone the cards open before the replay started', async () => {
    const project = await seedProject(fresh.database, 'others-orphan');
    await carded(project, 'o-before', { minutes: 40 });
    const replay = await carded(project, 'o-own', { minutes: 20 });
    await carded(project, 'o-after', { minutes: 10 });
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb({ ...onCards, replay: crypto.randomUUID() }) })
      .where('id', '=', replay)
      .execute();
    const listed = await transaction(fresh.database, async (open) =>
      ok(await othersOf()({ runId: replay, step: 'seen', transaction: open })),
    );
    expect(listed).toEqual(
      ok([{ title: 'Card o-before', url: 'https://tracker.example.com/o-before' }]),
    );
  });
});

describe('the pace port', () => {
  /**
   * Seeds a card run whose draft step succeeded some minutes ago.
   * @param minutes How long ago the draft finished.
   * @param workflow The run's workflow.
   * @returns The run id.
   */
  async function drafted(minutes: number, workflow = 'card.to-pr'): Promise<string> {
    const project = projects.get('pace') ?? seedProject(fresh.database, 'pace');
    projects.set('pace', project);
    const run = await seedRun(fresh.database, await project);
    await fresh.database.updateTable('runs').set({ workflow }).where('id', '=', run).execute();
    const at = new Date(Date.now() - minutes * 60_000);
    await seedStep(fresh.database, run, {
      name: 'draft',
      seq: 0,
      stage: 6,
      kind: 'local',
      display: 'tool',
      status: 'succeeded',
      started_at: at,
      finished_at: at,
    });
    return run;
  }

  test('counts the drafts card runs opened in the last hour and day, and reads the run deadline', async () => {
    await drafted(10);
    await drafted(50);
    await drafted(120);
    await drafted(60 * 25);
    await drafted(5, 'card.revise');
    const asking = await runOf('pace-asking');
    const deadline = await fresh.database
      .selectFrom('runs')
      .select('deadline_at')
      .where('id', '=', asking)
      .executeTakeFirstOrThrow();
    const counted = await transaction(fresh.database, async (open) =>
      ok(await paceOf()({ runId: asking, step: 'pace', transaction: open })),
    );
    expect(counted).toEqual({
      ok: true,
      value: { lastHour: 2, lastDay: 3, deadline: deadline.deadline_at },
    });
  });

  test('of two runs that count at once with room for one more, the second counts the first one let through', async () => {
    const seeded = projects.get('pace') ?? seedProject(fresh.database, 'pace');
    projects.set('pace', seeded);
    const project = await seeded;
    const runs = await Promise.all([
      seedRun(fresh.database, project),
      seedRun(fresh.database, project),
    ]);
    await fresh.database
      .updateTable('runs')
      .set({ workflow: 'card.to-pr' })
      .where('id', 'in', runs)
      .execute();
    const steps = await Promise.all(
      runs.map((run) =>
        seedStep(fresh.database, run, {
          name: 'pace',
          seq: 0,
          stage: 6,
          kind: 'local',
          status: 'running',
        }),
      ),
    );
    const before = await transaction(fresh.database, async (open) =>
      ok(await paceOf()({ runId: runIdSchema.parse(runs[0]), step: 'pace', transaction: open })),
    );
    if (!before.ok) throw new Error(before.error.code);
    const limit = before.value.lastHour + 1;
    const racer =
      (index: number): Racer<number, never> =>
      async (open, meet) => {
        await meet();
        const run = runIdSchema.parse(runs[index]);
        const pace = await paceOf()({ runId: run, step: 'pace', transaction: open });
        if (pace.lastHour < limit)
          await open
            .updateTable('steps')
            .set({ status: 'succeeded', jump_to: 'draft', finished_at: new Date() })
            .where('id', '=', steps[index] ?? '')
            .execute();
        return ok(pace.lastHour);
      };
    const counted = await race(fresh.database, racer(0), racer(1));
    await asOwner(fresh.database, (open) =>
      open.deleteFrom('steps').where('id', 'in', steps).execute(),
    );
    expect(
      counted
        .map((result) => (result.ok ? result.value : -1))
        .toSorted((left, right) => left - right),
    ).toEqual([limit - 1, limit]);
  });
});

describe('the claims port', () => {
  /** A logger that writes nothing. */
  const quiet = { log: () => undefined };
  /** The lines an upgrade of one package changes in package.json and yarn.lock. */
  const minimatch = [
    { path: 'package.json', ranges: [{ start: 42, count: 1, added: '1a1a1a1a1a1a1a1a' }] },
    { path: 'yarn.lock', ranges: [{ start: 1201, count: 4, added: '2b2b2b2b2b2b2b2b' }] },
  ];

  /**
   * Records a run's claim of its branch the way the claim step's output does, in a transaction.
   * @param open The transaction.
   * @param run The run.
   * @returns Once recorded.
   */
  async function claimIn(open: DatabaseTransaction, run: RunId): Promise<void> {
    await open
      .insertInto('steps')
      .values({
        run_id: run,
        name: 'claim',
        seq: 1,
        stage: 6,
        kind: 'local',
        display: 'tool',
        max_attempts: 3,
        status: 'succeeded',
        started_at: new Date(),
        finished_at: new Date(),
        output: jsonb({ claimed: true, rounds: [{ round: 1, hunks: minimatch }] }),
      })
      .execute();
  }

  /**
   * Seeds a card run whose latest round changed the package lines.
   * @param project The project id.
   * @param ticket The run's card.
   * @param columns The age, status, workflow and settings that differ from an open card run.
   * @returns The run id.
   */
  async function changing(
    project: string,
    ticket: string,
    columns: {
      readonly minutes?: number;
      readonly status?: 'running' | 'succeeded' | 'failed' | 'cancelled';
      readonly workflow?: string;
      readonly settings?: JsonValue;
    } = {},
  ): Promise<RunId> {
    const status = columns.status ?? 'running';
    const ended = status === 'succeeded' || status === 'failed' || status === 'cancelled';
    const run = await seedRun(fresh.database, project, {
      ticket,
      title: `Card ${ticket}`,
      workflow: columns.workflow ?? 'card.to-pr',
      status,
      ...(ended ? { finished_at: new Date() } : {}),
      ...(status === 'failed' ? { failure: { code: 'error_step_failed', message: 'failed' } } : {}),
      created_at: new Date(Date.now() - (columns.minutes ?? 0) * 60_000),
      settings: columns.settings ?? {},
    });
    await seedStep(fresh.database, run, {
      name: 'round',
      seq: 0,
      stage: 5,
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: {
        rounds: [
          { round: 1, hunks: [] },
          { round: 2, hunks: minimatch },
        ],
      },
    });
    return runIdSchema.parse(run);
  }

  /**
   * Lists the claims a run sees at the claim step, in a transaction of its own.
   * @param run The run.
   * @returns The claims.
   */
  async function claimsSeen(run: RunId): Promise<Awaited<ReturnType<ReturnType<typeof claimsOf>>>> {
    const listed = await transaction(fresh.database, async (open) =>
      ok(await claimsOf(quiet)({ runId: run, step: 'claim', transaction: open })),
    );
    if (!listed.ok) throw new Error(listed.error.code);
    return listed.value;
  }

  test("names a claimed machine finding's card by the card filed for its run, never by the finding's own link", async () => {
    const project = await seedProject(fresh.database, 'claims-named');
    const asking = await changing(project, 'cn-own', { settings: { tracker: 'board' } });
    const elsewhere = await changing(project, 'cn-public', { settings: { tracker: 'issues' } });
    const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };
    const query = 'https://logs.example.com/query?project=web&q=severity%3DERROR';
    const claimed = await changing(project, 'cn-filed', {
      minutes: 2,
      settings: { source: 'logs', filed, tracker: 'board' },
    });
    const unfiled = await changing(project, 'cn-unfiled', {
      minutes: 1,
      settings: { source: 'logs', tracker: 'board' },
    });
    await fresh.database
      .updateTable('runs')
      .set({ input: jsonb({ item: { url: query } }) })
      .where('id', 'in', [claimed, unfiled])
      .execute();
    await transaction(fresh.database, async (open) => {
      await claimIn(open, claimed);
      await claimIn(open, unfiled);
      return ok(undefined);
    });
    const named = async (run: RunId) =>
      (await claimsSeen(run)).map(({ title, key, url }) => ({ title, key, url }));
    expect(await named(asking)).toEqual([
      { title: 'Card cn-filed', ...filed },
      { title: 'Card cn-unfiled', key: undefined, url: undefined },
    ]);
    expect(await named(elsewhere)).toEqual([
      { title: 'Card cn-filed', key: undefined, url: undefined },
      { title: 'Card cn-unfiled', key: undefined, url: undefined },
    ]);
  });

  test("lists the open card runs of the project that claimed their branch, or pushed one, with their latest round's lines and pull request", async () => {
    const project = await seedProject(fresh.database, 'claims');
    const elsewhere = await seedProject(fresh.database, 'claims-elsewhere');
    const asking = await changing(project, 'k-own');
    const claimed = await changing(project, 'k-claimed', { minutes: 5 });
    const pushed = await changing(project, 'k-pushed', { minutes: 30 });
    await changing(project, 'k-unclaimed', { minutes: 2 });
    const away = await changing(elsewhere, 'k-away');
    const revise = await changing(project, 'k-revise', { workflow: 'card.revise' });
    for (const run of [asking, away, revise])
      await transaction(fresh.database, async (open) => ok(await claimIn(open, run)));
    await transaction(fresh.database, async (open) => ok(await claimIn(open, claimed)));
    await seedStep(fresh.database, pushed, {
      name: 'opened',
      seq: 2,
      stage: 6,
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
      output: {
        branch: `edgar/${pushed}`,
        pull: { number: 3, url: 'https://example.com/octo/web/pull/3' },
        rounds: [{ round: 1, hunks: minimatch }],
      },
    });
    expect(await claimsSeen(asking)).toEqual([
      { title: 'Card k-pushed', pull: 'https://example.com/octo/web/pull/3', hunks: minimatch },
      { title: 'Card k-claimed', hunks: minimatch },
    ]);
  });

  test.each(['merge', 'held'])(
    'never lists a run whose pull request merged at the %s wait and that waits for the deploy',
    async (wait) => {
      const project = await seedProject(fresh.database, `claims-merged-${wait}`);
      const asking = await changing(project, `m-own-${wait}`);
      const deploying = await changing(project, `m-deploying-${wait}`, { minutes: 30 });
      await transaction(fresh.database, async (open) => ok(await claimIn(open, deploying)));
      await seedStep(fresh.database, deploying, {
        name: wait,
        seq: 2,
        stage: 8,
        kind: 'wait',
        status: 'succeeded',
        started_at: new Date(),
        finished_at: new Date(),
        output: { state: 'merged', number: 3, url: 'https://example.com/octo/web/pull/3' },
      });
      expect(await claimsSeen(asking)).toEqual([]);
    },
  );

  test('logs a claim whose stored lines cannot be read, and reads it as changing no file', async () => {
    const project = await seedProject(fresh.database, 'claims-unreadable');
    const asking = await changing(project, 'u-own');
    const broken = await changing(project, 'u-broken', { minutes: 5 });
    await fresh.database
      .updateTable('steps')
      .set({ output: jsonb({ rounds: [{ round: 1, hunks: 'all of them' }] }) })
      .where('run_id', '=', broken)
      .execute();
    await transaction(fresh.database, async (open) => ok(await claimIn(open, broken)));
    await fresh.database
      .updateTable('steps')
      .set({ output: jsonb({ claimed: true, rounds: [{ round: 1, hunks: 'all of them' }] }) })
      .where('run_id', '=', broken)
      .where('name', '=', 'claim')
      .execute();
    const logged: { readonly level: string; readonly fields: unknown }[] = [];
    const listed = await transaction(fresh.database, async (open) =>
      ok(
        await claimsOf({
          log: (level, _message, fields) => {
            logged.push({ level, fields });
          },
        })({
          runId: asking,
          step: 'claim',
          transaction: open,
        }),
      ),
    );
    expect(listed).toEqual(ok([{ title: 'Card u-broken', hunks: [] }]));
    expect(logged).toEqual([{ level: 'warn', fields: { run: broken, code: 'invalid_type' } }]);
  });

  test('never lists a replay or a run that ended', async () => {
    const project = await seedProject(fresh.database, 'claims-ignored');
    const asking = await changing(project, 'i-own');
    const original = await changing(project, 'i-original', { minutes: 60, status: 'succeeded' });
    const replay = await changing(project, 'i-replay', { settings: { replay: original } });
    const failed = await changing(project, 'i-failed', { status: 'failed' });
    const cancelled = await changing(project, 'i-cancelled', { status: 'cancelled' });
    for (const run of [original, replay, failed, cancelled])
      await transaction(fresh.database, async (open) => ok(await claimIn(open, run)));
    expect(await claimsSeen(asking)).toEqual([]);
  });

  test('drops a run that claimed once it parks, and keeps one waiting on a person or a merge', async () => {
    const project = await seedProject(fresh.database, 'claims-moving');
    const asking = await changing(project, 'v-own');
    const parked = await changing(project, 'v-parked', { minutes: 3 });
    const person = await changing(project, 'v-person', { minutes: 2 });
    const merge = await changing(project, 'v-merge', { minutes: 1 });
    for (const run of [parked, person, merge])
      await transaction(fresh.database, async (open) => ok(await claimIn(open, run)));
    const titles = async () => (await claimsSeen(asking)).map((claim) => claim.title);
    expect(await titles()).toEqual(['Card v-parked', 'Card v-person', 'Card v-merge']);
    await moveTo(parked, 'parked');
    await moveTo(person, 'person');
    await moveTo(merge, 'merge');
    expect(await titles()).toEqual(['Card v-person', 'Card v-merge']);
  });

  test('covers the run that reaches the claim second, though it was created first', async () => {
    const project = await seedProject(fresh.database, 'claims-order');
    const earlier = await changing(project, 'o-earlier', { minutes: 20 });
    const later = await changing(project, 'o-later');
    expect(await claimsSeen(later)).toEqual([]);
    await transaction(fresh.database, async (open) => ok(await claimIn(open, later)));
    const seen = await claimsSeen(earlier);
    expect(seen.map((claim) => claim.title)).toEqual(['Card o-later']);
    expect(seen.some((claim) => likeness(minimatch, claim.hunks) === 'same')).toBe(true);
  });

  test('of two runs at the claim at once with the same lines, exactly one claims its branch', async () => {
    const project = await seedProject(fresh.database, 'claims-race');
    const runs = [await changing(project, 'r-one'), await changing(project, 'r-two')];
    const racer =
      (run: RunId): Racer<boolean, never> =>
      async (open, meet) => {
        await meet();
        const listed = await claimsOf(quiet)({ runId: run, step: 'claim', transaction: open });
        const covered = listed.some((claim) => likeness(minimatch, claim.hunks) === 'same');
        if (!covered) await claimIn(open, run);
        return ok(covered);
      };
    const [first, second] = runs;
    if (first === undefined || second === undefined) throw new Error('two runs were seeded');
    const raced = await race(fresh.database, racer(first), racer(second));
    expect(raced.filter((result) => result.ok && !result.value)).toHaveLength(1);
    expect(raced.filter((result) => result.ok && result.value)).toHaveLength(1);
    const claims = await fresh.database
      .selectFrom('steps')
      .select('run_id')
      .where('name', '=', 'claim')
      .where('run_id', 'in', runs)
      .execute();
    expect(claims).toHaveLength(1);
  });
});
