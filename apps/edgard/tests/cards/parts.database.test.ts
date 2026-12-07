import { afterAll, describe, expect, test } from 'bun:test';
import type { RunInput } from '@edgar/extension-workflows';
import { ProjectFile } from '@edgar/configuration';
import { ok, runId, upstreamId, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import {
  allowCard,
  disallowCard,
  pauseState,
  pauseWork,
  resumeWork,
  type LocalContext,
} from '@edgar/engine';
import { endPartOf, hearPartsOf, partsNowOf, partsOf, startPartOf } from '../../src/cards/parts';
import { seedProject, seedRun, seedStep } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

/**
 * A workspace project on one repository.
 * @param name The project.
 * @returns The project.
 */
function projectNamed(name: string) {
  return {
    folder: `/w/projects/${name}`,
    file: ProjectFile.parse({
      project: { name },
      repositories: [{ url: `https://github.com/octo/${name}.git` }],
    }),
  };
}

const workspace = [projectNamed('web'), projectNamed('api'), projectNamed('docs')];
const web = await seedProject(fresh.database, 'web');
const api = await seedProject(fresh.database, 'api');
await seedProject(fresh.database, 'docs');

/**
 * The input of the api part of a change the run planned.
 * @param run The run that planned the change.
 * @returns The part's input.
 */
function partInput(run: RunId): RunInput {
  return {
    trust: 'team',
    item: {
      upstreamId: upstreamId.parse('card-1'),
      version: '1',
      authorId: 'member-1',
      title: 'Submit once',
      body: '',
      labels: [],
      url: 'https://example.com/cards/1',
      state: 'open',
    },
    riders: [],
    base: null,
    part: {
      of: run,
      reason: 'The button submits twice.',
      plan: {
        title: 'Submit once',
        type: 'bug-fix',
        paths: ['src/submit.ts'],
        tests: [],
        risk: 'low',
        riskReason: 'One handler changes.',
        summary: 'Accept one submit per request id.',
      },
      siblings: ['octo/web'],
    },
  };
}

/**
 * Starts a part of the run's change in a project, in a step of the run.
 * @param run The run.
 * @param project The part's project.
 * @returns What the port answered.
 */
async function start(run: RunId, project: string) {
  return transaction(fresh.database, async (open) => {
    const context: LocalContext = { runId: run, step: 'planned', transaction: open };
    return ok(await startPartOf()(context, { project, input: partInput(run) }));
  });
}

/**
 * Starts the api part of a new run's change, and reads both runs.
 * @returns The planning run and its part's run.
 */
async function planWithPart(): Promise<{ readonly run: RunId; readonly part: RunId }> {
  const run = runId.parse(await seedRun(fresh.database, web));
  await start(run, 'api');
  const row = await fresh.database
    .selectFrom('runs')
    .select('id')
    .where('trigger_key', '=', `part:${run}:api`)
    .executeTakeFirstOrThrow();
  return { run, part: runId.parse(row.id) };
}

/** How the api part ended, once its planner found the shared premise wrong. */
const declined = {
  ending: 'declined',
  reason:
    'Edgar declined the card at plan: the premise is wrong, an earlier commit already fixed the fault',
} as const;

/**
 * Tells the run that planned the change how a run ended, in the run's last step.
 * @param run The run that ended.
 * @returns Once told.
 */
async function end(run: RunId, reason: string = declined.reason, followed?: true) {
  const ended = {
    ending: 'declined',
    reason,
    ...(followed === undefined ? {} : { followed }),
  } as const;
  return transaction(fresh.database, async (open) =>
    ok(await endPartOf()({ runId: run, step: 'ended', transaction: open }, ended)),
  );
}

/**
 * Starts a retry of a run with its input, as a person's comment on its card does.
 * @param run The run it retries.
 * @param project The run's project.
 * @returns The retry.
 */
async function retry(run: RunId, project: Awaited<ReturnType<typeof seedProject>>) {
  const { input } = await fresh.database
    .selectFrom('runs')
    .select('input')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const columns = {
    trigger_key: `retry:comment:${run}`,
    retry_of: run,
    retry_from_stage: 0,
    input,
  };
  return runId.parse(await seedRun(fresh.database, project, columns));
}

/**
 * Marks a run failed with a message, as a step that failed does.
 * @param run The run.
 * @param message Why it failed.
 * @returns Once marked.
 */
async function failed(run: RunId, message: string): Promise<void> {
  await fresh.database
    .updateTable('runs')
    .set({
      status: 'failed',
      finished_at: new Date('2026-01-01T10:00:00Z'),
      failure: jsonb({ kind: 'internal', message }),
    })
    .where('id', '=', run)
    .execute();
}

/**
 * Hears the endings a run's parts told it, in one of its steps.
 * @param run The run.
 * @returns What it heard.
 */
async function hear(run: RunId) {
  return transaction(fresh.database, async (open) =>
    ok(await hearPartsOf()({ runId: run, step: 'checked', transaction: open })),
  );
}

/**
 * Stores the pull request a run's draft step opened.
 * @param run The run.
 * @param url The pull request's address.
 * @param mount The forge mount of the run's project, when the stored state names it.
 * @returns Once stored.
 */
async function drafted(run: string, url: string, mount?: string): Promise<void> {
  const step = await seedStep(fresh.database, run, { name: 'draft', seq: 30, stage: 9 });
  const project = mount === undefined ? {} : { project: { mount } };
  await fresh.database
    .updateTable('steps')
    .set({ output: jsonb({ pull: { number: 3, url }, ...project }) })
    .where('id', '=', step)
    .execute();
}

describe('a change across repositories', () => {
  test("starts the part's run once, in the part's project, on the same card and settings", async () => {
    const run = runId.parse(
      await seedRun(fresh.database, web, { ticket: 'card-1', title: 'Submit once' }),
    );
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb({ tracker: 'linear', feed: 'cards' }) })
      .where('id', '=', run)
      .execute();
    expect(await start(run, 'api')).toEqual(ok(ok(undefined)));
    expect(await start(run, 'api')).toEqual(ok(ok(undefined)));
    const parts = await fresh.database
      .selectFrom('runs')
      .select(['project_id', 'ticket', 'title', 'settings', 'workflow'])
      .where('trigger_key', '=', `part:${run}:api`)
      .execute();
    expect(parts).toEqual([
      {
        project_id: api,
        ticket: 'card-1',
        title: 'Submit once',
        settings: { tracker: 'linear', feed: 'cards' },
        workflow: 'card.flow',
      },
    ]);
    const input = await fresh.database
      .selectFrom('runs')
      .select('input')
      .where('trigger_key', '=', `part:${run}:api`)
      .executeTakeFirstOrThrow();
    expect(input.input).toMatchObject({ part: { of: run, siblings: ['octo/web'] } });
  });

  test("a part of a card a pause lets start may start too, in the part's project, and a card the pause holds stays held", async () => {
    const run = runId.parse(await seedRun(fresh.database, web, { ticket: 'card-7' }));
    const held = runId.parse(await seedRun(fresh.database, web, { ticket: 'card-8' }));
    await transaction(fresh.database, (open) => pauseWork(open, null, 'Proving a fix'));
    await transaction(fresh.database, (open) => allowCard(open, null, run));
    await start(run, 'api');
    await start(held, 'api');
    const state = await pauseState(fresh.database);
    await transaction(fresh.database, (open) => resumeWork(open, null));
    expect(state.allowed).toEqual([
      { project: 'api', ticket: 'card-7' },
      { project: 'web', ticket: 'card-7' },
    ]);
  });

  test('allowing a card while a pause is open also allows the parts it started before, and taking it back takes back them too', async () => {
    const run = runId.parse(await seedRun(fresh.database, web, { ticket: 'card-9' }));
    await start(run, 'api');
    await transaction(fresh.database, (open) => pauseWork(open, null, 'Proving a fix'));
    await transaction(fresh.database, (open) => allowCard(open, null, run));
    const allowed = await pauseState(fresh.database);
    const taken = await transaction(fresh.database, (open) => disallowCard(open, null, run));
    const left = await pauseState(fresh.database);
    await transaction(fresh.database, (open) => resumeWork(open, null));
    expect(allowed.allowed).toEqual([
      { project: 'api', ticket: 'card-9' },
      { project: 'web', ticket: 'card-9' },
    ]);
    expect([taken.ok, left.allowed]).toEqual([true, []]);
  });

  test('refuses a part in a project the database does not hold, and starts nothing', async () => {
    const run = runId.parse(await seedRun(fresh.database, web));
    const started = await start(run, 'billing');
    expect(started).toMatchObject({
      ok: true,
      value: { ok: false, error: { code: 'error_part_project_unknown' } },
    });
    const rows = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', 'like', `part:${run}:%`)
      .execute();
    expect(rows).toEqual([]);
  });

  test("lists the other runs' pull requests by repository, for the planning run and for a part, never its own", async () => {
    const run = runId.parse(await seedRun(fresh.database, web));
    await start(run, 'api');
    const part = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', '=', `part:${run}:api`)
      .executeTakeFirstOrThrow();
    const read = partsOf(fresh.database, workspace);
    expect(await read({ runId: run, step: 'ready' })).toEqual(ok([]));
    await drafted(part.id, 'https://example.com/octo/api/pull/3');
    await drafted(run, 'https://example.com/octo/web/pull/7');
    expect(await read({ runId: run, step: 'ready' })).toEqual(
      ok([{ repository: 'octo/api', url: 'https://example.com/octo/api/pull/3', ending: null }]),
    );
    expect(await read({ runId: runId.parse(part.id), step: 'ready' })).toEqual(
      ok([{ repository: 'octo/web', url: 'https://example.com/octo/web/pull/7', ending: null }]),
    );
  });

  test('a part that ends declined tells the run that planned the change once, which hears it once, and a run in no change tells nobody', async () => {
    const { run, part } = await planWithPart();
    const alone = runId.parse(await seedRun(fresh.database, web));
    await end(part);
    await end(part);
    await end(alone);
    const kept = await fresh.database
      .selectFrom('signals')
      .select(['run_id', 'name', 'dedupe_key', 'status'])
      .where('name', '=', 'part.ended')
      .where('run_id', 'in', [run, part, alone])
      .execute();
    expect(kept).toEqual([{ run_id: run, name: 'part.ended', dedupe_key: part, status: 'kept' }]);
    expect(await hear(run)).toEqual(ok([{ run: part, project: 'api', ...declined }]));
    expect(await hear(run)).toEqual(ok([]));
  });

  test('lists how each other run ended without a pull request: declined as its signal says, or failed with its message', async () => {
    const { run, part } = await planWithPart();
    const read = partsOf(fresh.database, workspace);
    await end(part);
    expect(await read({ runId: run, step: 'vet' })).toEqual(
      ok([{ repository: 'octo/api', url: null, ending: declined }]),
    );
    await fresh.database
      .updateTable('runs')
      .set({
        status: 'failed',
        finished_at: new Date('2026-01-01T10:00:00Z'),
        failure: jsonb({ kind: 'internal', message: 'The checks broke.' }),
      })
      .where('id', '=', run)
      .execute();
    expect(await read({ runId: part, step: 'vet' })).toEqual(
      ok([
        {
          repository: 'octo/web',
          url: null,
          ending: { ending: 'failed', reason: 'The checks broke.' },
        },
      ]),
    );
  });

  test('keeps at most the reason a list keeps', async () => {
    const { run, part } = await planWithPart();
    await end(part, 'premise '.repeat(400));
    const heard = await hear(run);
    if (!heard.ok) throw new Error('nothing heard');
    expect(heard.value[0]?.reason).toHaveLength(2000);
  });

  test('a part retried after it declined is judged by its newest attempt, and the run that planned the change hears both endings, oldest kept first', async () => {
    const { run, part } = await planWithPart();
    const read = partsOf(fresh.database, workspace);
    await end(part, 'The fault is already fixed.');
    const again = await retry(part, api);
    expect(await read({ runId: run, step: 'vet' })).toEqual(ok([]));
    await end(again, 'It was covered after all.');
    const covered = { ending: 'declined', reason: 'It was covered after all.' } as const;
    expect(await read({ runId: run, step: 'vet' })).toEqual(
      ok([{ repository: 'octo/api', url: null, ending: covered }]),
    );
    await fresh.database
      .updateTable('signals')
      .set({ created_at: sql<Date>`created_at + interval '1 hour'` })
      .where('dedupe_key', '=', part)
      .execute();
    expect(await hear(run)).toEqual(
      ok([
        { run: again, project: 'api', ...covered },
        { run: part, project: 'api', ending: 'declined', reason: 'The fault is already fixed.' },
      ]),
    );
    await failed(await retry(again, api), 'The checks broke.');
    expect(await read({ runId: run, step: 'vet' })).toEqual(
      ok([
        {
          repository: 'octo/api',
          url: null,
          ending: { ending: 'failed', reason: 'The checks broke.' },
        },
      ]),
    );
  });

  test('a retry of the run that planned the change judges nothing told before it started, yet lists it in its own step transaction', async () => {
    const { run, part } = await planWithPart();
    await end(part);
    const again = await retry(run, web);
    expect(await hear(again)).toEqual(ok([]));
    expect(await hear(run)).toEqual(ok([]));
    const listed = await transaction(fresh.database, async (open) =>
      ok(await partsNowOf(workspace)({ runId: again, step: 'vet', transaction: open })),
    );
    expect(listed).toEqual(ok([{ repository: 'octo/api', url: null, ending: declined }]));
    expect(await partsOf(fresh.database, workspace)({ runId: part, step: 'vet' })).toEqual(ok([]));
  });

  test('an ending of any member reaches every other member of the change: a part tells its sibling and the run that planned it, and that run tells its parts', async () => {
    const { run, part } = await planWithPart();
    await start(run, 'docs');
    const docs = runId.parse(
      (
        await fresh.database
          .selectFrom('runs')
          .select('id')
          .where('trigger_key', '=', `part:${run}:docs`)
          .executeTakeFirstOrThrow()
      ).id,
    );
    await end(part);
    expect(await hear(docs)).toEqual(ok([{ run: part, project: 'api', ...declined }]));
    expect(await hear(run)).toEqual(ok([{ run: part, project: 'api', ...declined }]));
    expect(await hear(part)).toEqual(ok([]));
    await end(run, 'Nothing to change.');
    const told = { run, project: 'web', ending: 'declined', reason: 'Nothing to change.' } as const;
    expect(await hear(docs)).toEqual(ok([told]));
    expect(await hear(part)).toEqual(ok([told]));
    expect(await partsOf(fresh.database, workspace)({ runId: docs, step: 'vet' })).toEqual(
      ok([
        { repository: 'octo/api', url: null, ending: declined },
        {
          repository: 'octo/web',
          url: null,
          ending: { ending: 'declined', reason: 'Nothing to change.' },
        },
      ]),
    );
  });

  test('a retry of a part hears only what was told after it started, never the endings its own first decline caused', async () => {
    const { run, part } = await planWithPart();
    await start(run, 'docs');
    const docs = runId.parse(
      (
        await fresh.database
          .selectFrom('runs')
          .select('id')
          .where('trigger_key', '=', `part:${run}:docs`)
          .executeTakeFirstOrThrow()
      ).id,
    );
    await end(part);
    await end(docs, 'Followed the api decline.', true);
    expect(await hear(run)).toEqual(
      ok([
        { run: part, project: 'api', ...declined },
        {
          run: docs,
          project: 'docs',
          ending: 'declined',
          reason: 'Followed the api decline.',
          followed: true,
        },
      ]),
    );
    const again = await retry(part, api);
    expect(await hear(again)).toEqual(ok([]));
    await end(run, 'Nothing to change.');
    expect(await hear(again)).toEqual(
      ok([{ run, project: 'web', ending: 'declined', reason: 'Nothing to change.' }]),
    );
  });
});

describe('a part reports to the run that planned its change', () => {
  /**
   * Tells the other members of the change how a run stands.
   * @param run The run.
   * @param ending How it stands.
   * @returns Once told.
   */
  async function told(run: RunId, ending: 'ready' | 'merged' | 'closed', head?: string) {
    const on = head === undefined ? {} : { head };
    return transaction(fresh.database, async (open) =>
      ok(
        await endPartOf()(
          { runId: run, step: 'merged', transaction: open },
          { ending, reason: 'https://example.com/octo/api/pull/3', ...on },
        ),
      ),
    );
  }

  test("a part's ready pull request and its merge reach only the run that planned the change, the ready once for each head, and the list reads the merge, the readiness and where the pull request is", async () => {
    const { run, part } = await planWithPart();
    await start(run, 'docs');
    const docs = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', '=', `part:${run}:docs`)
      .executeTakeFirstOrThrow();
    await drafted(part, 'https://example.com/octo/api/pull/3', 'github');
    await told(part, 'ready', 'aaa');
    await told(part, 'ready', 'aaa');
    await told(part, 'ready', 'bbb');
    await told(part, 'merged');
    const kept = await fresh.database
      .selectFrom('signals')
      .select(['run_id', 'dedupe_key'])
      .where('name', '=', 'part.ended')
      .where('run_id', 'in', [run, part, runId.parse(docs.id)])
      .orderBy('id')
      .execute();
    expect(kept).toEqual([
      { run_id: run, dedupe_key: `${part}:ready:aaa` },
      { run_id: run, dedupe_key: `${part}:ready:bbb` },
      { run_id: run, dedupe_key: part },
    ]);
    expect(await partsOf(fresh.database, workspace)({ runId: run, step: 'vet' })).toEqual(
      ok([
        {
          repository: 'octo/api',
          url: 'https://example.com/octo/api/pull/3',
          ending: { ending: 'merged', reason: 'https://example.com/octo/api/pull/3' },
          number: 3,
          mount: 'github',
          ready: true,
        },
      ]),
    );
  });

  test('a failed part is listed with the fix its failure gives', async () => {
    const { run, part } = await planWithPart();
    await fresh.database
      .updateTable('runs')
      .set({
        status: 'failed',
        finished_at: new Date('2026-01-01T10:00:00Z'),
        failure: jsonb({ kind: 'unavailable', message: 'The checks fail.', fix: 'Fix them.' }),
      })
      .where('id', '=', part)
      .execute();
    expect(await partsOf(fresh.database, workspace)({ runId: run, step: 'vet' })).toEqual(
      ok([
        {
          repository: 'octo/api',
          url: null,
          ending: { ending: 'failed', reason: 'The checks fail.', fix: 'Fix them.' },
        },
      ]),
    );
  });

  test('the part a retry of the run that planned the change starts again stands in for the one its earlier attempt started', async () => {
    const { run, part } = await planWithPart();
    await drafted(part, 'https://example.com/octo/api/pull/3');
    const again = await retry(run, web);
    await start(again, 'api');
    const fresher = await fresh.database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', '=', `part:${again}:api`)
      .executeTakeFirstOrThrow();
    await drafted(fresher.id, 'https://example.com/octo/api/pull/9');
    expect(await partsOf(fresh.database, workspace)({ runId: again, step: 'vet' })).toEqual(
      ok([{ repository: 'octo/api', url: 'https://example.com/octo/api/pull/9', ending: null }]),
    );
  });
});
