import { routes } from '@edgar/contracts';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createRunsScreenshots } from '../../src/handlers/screenshots';
import { contextOf, seedProject, seedRun, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const at = new Date('2026-01-01T10:00:00Z');
const done = { status: 'succeeded', started_at: at, finished_at: at } as const;
const run = await seedRun(database, alpha, done);
const other = await seedRun(database, beta, done);
const empty = await seedRun(database, alpha, { status: 'running', started_at: at });
const home = `${'a'.repeat(32)}.png`;
const health = `${'b'.repeat(32)}.webp`;

/**
 * Keeps one artifact of a run, with a public name when given.
 * @param runId The run.
 * @param path The artifact's path in the run's folder.
 * @param publicName The name `/pub/` serves it under, or null for a file that is no image.
 * @returns Nothing.
 */
async function keep(runId: string, path: string, publicName: string | null): Promise<void> {
  await database
    .insertInto('artifacts')
    .values({
      run_id: runId,
      kind: 'file',
      path,
      sha256: Buffer.alloc(32),
      bytes: 9,
      public_name: publicName,
    })
    .execute();
}

await keep(run, 'evidence/stack-screenshots/home.png', home);
await keep(run, 'evidence/stack-screenshots/health.webp', health);
await keep(run, 'evidence/stack-screenshots/notes.txt', null);
await keep(other, 'evidence/stack-screenshots/home.png', `${'c'.repeat(32)}.png`);

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const screenshots = createRunsScreenshots({ database });

describe('runsScreenshots', () => {
  test('lists the images a run kept, in path order, by file name and public name, and leaves out files that are no image', async () => {
    const answer = await screenshots({ runId: run }, viewer);
    if (!answer.ok) throw new Error(`the screenshots failed: ${answer.error.code}`);
    expect(routes.runsScreenshots.output.parse(answer.value)).toEqual({
      images: [
        { name: 'health.webp', publicName: health },
        { name: 'home.png', publicName: home },
      ],
    });
  });

  test('answers no images for a run that kept none', async () => {
    expect(await screenshots({ runId: empty }, viewer)).toEqual({
      ok: true,
      value: { images: [] },
    });
  });

  test('answers not found for a run the member cannot see', async () => {
    expect(await screenshots({ runId: other }, viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });

  test('passes a database failure through', async () => {
    const answer = await createRunsScreenshots({ database: unreachable })({ runId: run }, viewer);
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});
