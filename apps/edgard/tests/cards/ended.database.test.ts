import { afterAll, describe, expect, test } from 'bun:test';
import { ok, runId, type Forge, type PullRequest, type RunId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { announceEndedDrafts, endedWatchDays } from '../../src/cards/ended';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const project = await seedProject(fresh.database, 'acme-web');

/** The pull request each pass reads, by number. */
const pulls = new Map<number, PullRequest>();

const forge: Forge = {
  head: async () => ok(undefined),
  branch: async () => ok(undefined),
  commit: async () => ok({ sha: 'a'.repeat(40) }),
  pull: async (_repository, number) =>
    ok(
      pulls.get(number) ?? {
        number,
        url: 'https://example.com/acme/web/pull/1',
        head: 'h',
        headSha: 's',
        draft: true,
        state: 'open',
      },
    ),
  findPull: async () => ok(undefined),
  openDraft: async () =>
    ok({ number: 1, url: 'u', head: 'h', headSha: 's', draft: true, state: 'open' }),
  checks: async () => ok([]),
  rerun: async () => ok(undefined),
  ready: async () => ok(undefined),
};

/**
 * Seeds a card run that ended, with its newest stored state.
 * @param number Its pull request's number.
 * @param state What its newest stored state says of the announcement.
 * @param daysAgo How many days ago it ended.
 * @returns The run's id.
 */
async function endedRun(number: number, state: boolean, daysAgo = 1): Promise<RunId> {
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  const run = runId.parse(
    await seedRun(fresh.database, project, { workflow: 'card.to-pr', started_at: at }),
  );
  await fresh.database
    .updateTable('runs')
    .set({ status: 'failed', finished_at: at, failure: { code: 'error_ci_stopped' } })
    .where('id', '=', run)
    .execute();
  const input = { project: { mount: 'github', repository: 'acme/web' }, pull: { number } };
  for (const [seq, unannounced] of [
    [1, true],
    [2, state],
  ] as const)
    await fresh.database
      .insertInto('steps')
      .values({
        run_id: run,
        name: `step-${seq}`,
        seq,
        stage: 7,
        kind: 'local',
        display: 'model',
        max_attempts: 3,
        input: jsonb({ ...input, unannounced }),
      })
      .execute();
  return run;
}

/**
 * Runs one pass, recording each run it announced.
 * @returns The runs announced.
 */
async function pass(): Promise<RunId[]> {
  const told: RunId[] = [];
  const signal = new AbortController().signal;
  const forges = new Map([['github', forge]]);
  const done = await announceEndedDrafts(fresh.database, {
    forges,
    signal,
    announce: async (context) => {
      told.push(context.runId);
      return true;
    },
  });
  if (!done.ok) throw new Error(done.error.code);
  return told;
}

describe('a card run that ended with a draft nobody was told of', () => {
  test('is announced when a person marks its pull request ready, and never while it is a draft, after it was announced, or past the window', async () => {
    const readied = await endedRun(11, true);
    const drafted = await endedRun(12, true);
    const told = await endedRun(13, false);
    const old = await endedRun(14, true, endedWatchDays + 1);
    for (const number of [11, 13, 14])
      pulls.set(number, {
        number,
        url: `https://example.com/acme/web/pull/${number}`,
        head: 'h',
        headSha: 's',
        draft: false,
        state: 'open',
      });
    const announced = await pass();
    expect(announced).toContain(readied);
    expect(announced).not.toContain(drafted);
    expect(announced).not.toContain(told);
    expect(announced).not.toContain(old);
  });

  test('is not announced again once its opened comment or ready notice was owed', async () => {
    const commented = await endedRun(21, true);
    const notified = await endedRun(22, true);
    for (const number of [21, 22])
      pulls.set(number, {
        number,
        url: `https://example.com/acme/web/pull/${number}`,
        head: 'h',
        headSha: 's',
        draft: false,
        state: 'open',
      });
    await fresh.database
      .insertInto('owed_writes')
      .values({
        extension: 'linear',
        target: 'ACME-1',
        slot: `comment:opened:${commented}`,
        desired: jsonb('I opened a pull request for this.'),
        run_id: commented,
      })
      .execute();
    await fresh.database
      .insertInto('outbox')
      .values({
        subscriber: 'notifier',
        run_id: notified,
        dedupe_key: `${notified}:pulls_ready`,
        payload: '{"kind":"pulls_ready","draft":false}',
        max_attempts: 3,
      })
      .execute();
    const announced = await pass();
    expect(announced).not.toContain(commented);
    expect(announced).not.toContain(notified);
  });
});
