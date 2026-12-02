import { routes } from '@edgar/contracts';
import { jsonb, type Json } from '@edgar/database';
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

/**
 * Records a step of a run with what it stored.
 * @param runId The run.
 * @param name The step.
 * @param seq Its place in the run.
 * @param output What it stored.
 * @returns Nothing.
 */
async function stepWith(runId: string, name: string, seq: number, output: Json): Promise<void> {
  await database
    .insertInto('steps')
    .values({
      run_id: runId,
      name,
      seq,
      stage: 6,
      kind: 'local',
      display: 'hidden',
      max_attempts: 1,
      output: jsonb(output),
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
      notes: [],
    });
  });

  test('lists the images as the latest evidence shows them, with the lines beside them', async () => {
    const shown = await seedRun(database, alpha, done);
    const names = ['a', 'b', 'c'].map((letter) => `${letter}${'d'.repeat(31)}.png`);
    const [after, before, other] = names;
    if (after === undefined || before === undefined || other === undefined)
      throw new Error('three names were made');
    await keep(shown, 'evidence/screens/after-1.png', after);
    await keep(shown, 'evidence/screens/before-1.png', before);
    await keep(shown, 'evidence/a-stack/home.png', other);
    const section =
      'One page.\n![Before: /](evidence:before-1.png)![After: /](evidence:after-1.png)';
    await stepWith(shown, 'evidence', 1, { evidence: [{ mount: 'screens', section: 'Old.' }] });
    await stepWith(shown, 'collect', 2, {
      evidence: [{ mount: 'screens', section, files: [] }],
      slot: 'kept apart',
    });
    await stepWith(shown, 'vet', 3, { evidence: 'not read' });
    expect(await screenshots({ runId: shown }, viewer)).toEqual({
      ok: true,
      value: {
        images: [
          { name: 'Before: /', publicName: before },
          { name: 'After: /', publicName: after },
          { name: 'home.png', publicName: other },
        ],
        notes: ['One page.'],
      },
    });
  });

  test('lists only what the newest evidence shows when it was taken again, and nothing old of a provider that failed', async () => {
    const shown = await seedRun(database, alpha, done);
    const take = 'c'.repeat(40);
    const names = ['1', '2', '3', '4'].map((letter) => `${letter}${'d'.repeat(31)}.png`);
    const [first, again, failed, apart] = names;
    if (first === undefined || again === undefined || failed === undefined || apart === undefined)
      throw new Error('four names were made');
    await keep(shown, 'evidence/screens/home.png', first);
    await keep(shown, `evidence/screens/${take}/home.png`, again);
    await keep(shown, 'evidence/late/home.png', failed);
    await keep(shown, 'evidence/other/home.png', apart);
    const section = '![Home](evidence:home.png)';
    await stepWith(shown, 'collect', 1, { evidence: [{ mount: 'screens', section }] });
    await stepWith(shown, 'retake', 2, {
      evidence: [
        { mount: 'screens', section, take },
        { mount: 'late', failure: 'error_evidence_late' },
      ],
    });
    expect(await screenshots({ runId: shown }, viewer)).toEqual({
      ok: true,
      value: {
        images: [
          { name: 'Home', publicName: again },
          { name: 'home.png', publicName: apart },
        ],
        notes: ['The evidence from late could not be collected: error_evidence_late.'],
      },
    });
  });

  test('refuses evidence of another shape', async () => {
    const broken = await seedRun(database, alpha, done);
    await stepWith(broken, 'collect', 1, { evidence: [{ mount: 'screens' }] });
    expect(await screenshots({ runId: broken }, viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_step_output_invalid' },
    });
  });

  test('answers no images for a run that kept none', async () => {
    expect(await screenshots({ runId: empty }, viewer)).toEqual({
      ok: true,
      value: { images: [], notes: [] },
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
