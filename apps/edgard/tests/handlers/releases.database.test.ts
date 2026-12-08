import { jsonb, type Json } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createReleases } from '../../src/handlers/releases';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

const plan = {
  title: 'Stop the button from submitting twice',
  type: 'bug-fix',
  paths: ['src/button.ts'],
  tests: ['the button submits once'],
  risk: 'medium',
  riskReason: 'The click handler changes.',
  summary: 'Stop the button from submitting twice.',
};

/**
 * Inserts a finished step of a run with its output.
 * @param runId The run.
 * @param name The step's name.
 * @param seq Its order.
 * @param output Its output.
 * @param finishedAt When it finished.
 * @returns Once it is written.
 */
async function stepWith(
  runId: string,
  name: string,
  seq: number,
  output: Json,
  finishedAt: Date,
): Promise<void> {
  await database
    .insertInto('steps')
    .values({
      run_id: runId,
      name,
      seq,
      stage: 8,
      kind: 'local',
      display: 'hidden',
      status: 'succeeded',
      max_attempts: 1,
      output: jsonb(output),
      finished_at: finishedAt,
    })
    .execute();
}

/**
 * Inserts a card.to-pr run whose pull request merged, with its plan, and the live word of its deploy wait when given.
 * @param project The project id.
 * @param title The card's title.
 * @param mergedAt When its pull request merged.
 * @param live The commit and deploy time its fix went live with, if it did.
 * @param extra What its plan adds.
 * @param card The card's key and link, and the run's settings.
 * @returns The run id.
 */
async function mergedCard(
  project: string,
  title: string,
  mergedAt: string,
  live: { readonly commit: string; readonly deployedAt: string } | undefined,
  extra: Readonly<Record<string, Json>> = {},
  card: { readonly item: Json; readonly settings: Json } = {
    item: { key: 'WEB-1', url: 'https://tracker.example.com/acme/WEB-1' },
    settings: {},
  },
): Promise<string> {
  const runId = await seedRun(database, project, {
    status: 'succeeded',
    title,
    started_at: new Date(mergedAt),
    finished_at: new Date(mergedAt),
    input: { trust: 'team', item: card.item },
    settings: card.settings,
  });
  await database
    .updateTable('runs')
    .set({ workflow: 'card.to-pr' })
    .where('id', '=', runId)
    .execute();
  await stepWith(runId, 'draft', 1, { plan: { ...plan, ...extra } }, new Date(mergedAt));
  await stepWith(
    runId,
    'merge',
    2,
    {
      number: 7,
      state: 'merged',
      url: 'https://github.com/octo/example/pull/7',
      mergeCommit: 'd'.repeat(40),
    },
    new Date(mergedAt),
  );
  if (live === undefined) return runId;
  await database
    .insertInto('signals')
    .values({
      run_id: runId,
      name: 'deploy.live',
      dedupe_key: `${live.commit}:production:live`,
      payload: jsonb({
        outcome: 'live',
        environment: 'production',
        fleets: [{ fleet: 'web', commit: live.commit, deployedAt: live.deployedAt }],
      }),
      sent_by: 'engine:deploys',
    })
    .execute();
  return runId;
}

const older = await mergedCard(alpha, 'The button submits twice', '2026-03-01T09:00:00Z', {
  commit: first,
  deployedAt: '2026-03-01T10:00:00Z',
});
const newer = await mergedCard(alpha, 'Saving loses the draft', '2026-03-04T09:00:00Z', {
  commit: second,
  deployedAt: '2026-03-05T10:00:00Z',
});
const breaking = await mergedCard(
  alpha,
  'The submit option has a confusing name',
  '2026-03-03T09:00:00Z',
  undefined,
  { breaking: true, migration: 'Rename the submit option to send.' },
);
const closed = await seedRun(database, alpha, {
  status: 'running',
  title: 'Closed unmerged',
  started_at: new Date('2026-03-02T09:00:00Z'),
});
await database
  .updateTable('runs')
  .set({ workflow: 'card.to-pr' })
  .where('id', '=', closed)
  .execute();
await stepWith(
  closed,
  'merge',
  1,
  { number: 8, state: 'closed', url: 'https://github.com/octo/example/pull/8' },
  new Date('2026-03-02T09:00:00Z'),
);
await mergedCard(beta, 'Hidden card', '2026-03-01T09:00:00Z', {
  commit: first,
  deployedAt: '2026-03-01T10:00:00Z',
});

const gamma = await seedProject(database, 'gamma');
const query = { key: 'prod:0a1b2c3d4e5f', url: 'https://logs.example.com/query?project=web' };
const unfiled = await mergedCard(
  gamma,
  'Errors on checkout',
  '2026-03-01T09:00:00Z',
  {
    commit: first,
    deployedAt: '2026-03-01T10:00:00Z',
  },
  {},
  { item: query, settings: { source: 'logs' } },
);
const filedCard = { key: 'ABC-123', url: 'https://tracker.example.com/acme/ABC-123' };
const filedRun = await mergedCard(
  gamma,
  'Timeouts on search',
  '2026-03-01T08:00:00Z',
  {
    commit: first,
    deployedAt: '2026-03-01T10:00:00Z',
  },
  {},
  { item: query, settings: { source: 'logs', filed: filedCard } },
);

const delta = await seedProject(database, 'delta');
const heldMerged = await mergedCard(delta, 'Held, then merged', '2026-03-01T09:00:00Z', {
  commit: first,
  deployedAt: '2026-03-01T10:00:00Z',
});
await database
  .updateTable('steps')
  .set({ name: 'held' })
  .where('run_id', '=', heldMerged)
  .where('name', '=', 'merge')
  .execute();

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [
    { email: 'viewer@example.com', role: 'viewer', project: 'alpha' },
    { email: 'viewer@example.com', role: 'viewer', project: 'gamma' },
    { email: 'viewer@example.com', role: 'viewer', project: 'delta' },
  ],
});
const releases = createReleases({ database });

describe('releases', () => {
  test("builds each release's notes from the cards that merged before it, breaking changes first", async () => {
    const answer = await releases({ project: 'alpha', limit: 10 }, viewer);
    if (!answer.ok) throw new Error(`the releases were refused: ${answer.error.code}`);
    expect(
      answer.value.releases.map((release) => ({
        environment: release.environment,
        commit: release.commit,
        deployedAt: release.deployedAt,
        notes: release.notes.map((note) => [note.runId, note.why, note.breaking, note.migration]),
      })),
    ).toEqual([
      {
        environment: 'production',
        commit: second,
        deployedAt: '2026-03-05T10:00:00.000Z',
        notes: [
          [
            breaking,
            'The submit option has a confusing name',
            true,
            'Rename the submit option to send.',
          ],
          [newer, 'Saving loses the draft', false, null],
        ],
      },
      {
        environment: 'production',
        commit: first,
        deployedAt: '2026-03-01T10:00:00.000Z',
        notes: [[older, 'The button submits twice', false, null]],
      },
    ]);
    expect(answer.value.releases[0]?.notes[0]).toEqual({
      runId: breaking,
      why: 'The submit option has a confusing name',
      card: { key: 'WEB-1', url: 'https://tracker.example.com/acme/WEB-1' },
      pull: { number: 7, url: 'https://github.com/octo/example/pull/7' },
      mergedAt: '2026-03-03T09:00:00.000Z',
      changed: 'Stop the button from submitting twice.',
      impact: { risk: 'medium', reason: 'The click handler changes.' },
      breaking: true,
      migration: 'Rename the submit option to send.',
    });
    expect(answer.value.nextCursor).toBeNull();
  });

  test("names a machine finding's card by the card filed for it, and never by the finding's own link", async () => {
    const answer = await releases({ project: 'gamma', limit: 10 }, viewer);
    if (!answer.ok) throw new Error(`the releases were refused: ${answer.error.code}`);
    const cards = new Map(
      answer.value.releases.flatMap((release) =>
        release.notes.map((note) => [note.runId, note.card]),
      ),
    );
    expect(cards.get(filedRun)).toEqual(filedCard);
    expect(cards.get(unfiled)).toEqual({ key: null, url: null });
    expect(JSON.stringify(answer.value)).not.toContain(query.url);
  });

  test("lists a card whose merge a held draft's question heard, as one the merge wait heard", async () => {
    const answer = await releases({ project: 'delta', limit: 10 }, viewer);
    if (!answer.ok) throw new Error(`the releases were refused: ${answer.error.code}`);
    expect(answer.value.releases.flatMap((release) => release.notes.map((note) => note.runId))).toEqual([
      heldMerged,
    ]);
  });

  test('pages through the releases, newest first', async () => {
    const page = await releases({ project: 'alpha', limit: 1 }, viewer);
    expect(page).toMatchObject({
      ok: true,
      value: { releases: [{ commit: second }], nextCursor: '1' },
    });
    const next = await releases({ project: 'alpha', limit: 1, cursor: '1' }, viewer);
    expect(next).toMatchObject({
      ok: true,
      value: { releases: [{ commit: first }], nextCursor: null },
    });
  });

  test('answers no releases for an environment none went live in', async () => {
    const answer = await releases({ project: 'alpha', environment: 'staging', limit: 10 }, viewer);
    expect(answer).toEqual({ ok: true, value: { releases: [], nextCursor: null } });
  });

  test('refuses a project the member cannot see, and one that does not exist', async () => {
    const answers = [
      await releases({ project: 'beta', limit: 10 }, viewer),
      await releases({ project: 'nowhere', limit: 10 }, viewer),
    ];
    expect(answers).toMatchObject([
      { ok: false, error: { code: 'error_project_not_found' } },
      { ok: false, error: { code: 'error_project_not_found' } },
    ]);
  });
});
