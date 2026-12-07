import { ProjectFile, type Project } from '@edgar/configuration';
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { projectDigest, syncProjects } from '../../src/process/projects';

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

beforeEach(async () => {
  await asOwner(current().database, (open) => open.deleteFrom('projects').execute());
});

/**
 * Builds a project of the workspace.
 * @param name Its name.
 * @param url Its repository.
 * @returns The project.
 */
function project(name: string, url = `https://example.com/${name}`): Project {
  return {
    folder: `/workspace/projects/${name}`,
    file: ProjectFile.parse({ project: { name }, repositories: [{ url }] }),
  };
}

/**
 * Reads every project row, oldest first.
 * @returns The rows.
 */
function rows() {
  return current()
    .database.selectFrom('projects')
    .select(['slug', 'path', 'config_digest', 'archived_at'])
    .orderBy('created_at')
    .orderBy('slug')
    .execute();
}

describe('syncProjects', () => {
  test("archives by the database's clock, so a host clock behind it never breaks the sync", async () => {
    await syncProjects(current().database, [project('web'), project('api')]);
    setSystemTime(new Date(Date.now() - 3_600_000));
    const archived = await syncProjects(current().database, [project('web')]).finally(() => {
      setSystemTime();
    });
    expect(archived).toEqual({ ok: true, value: { active: ['web'], archived: ['api'] } });
  });

  test('creates, updates and archives rows to match the workspace, never deleting one', async () => {
    const web = project('web');
    const first = await syncProjects(current().database, [web, project('api')]);
    expect(first).toEqual({ ok: true, value: { active: ['web', 'api'], archived: [] } });
    const moved = project('web', 'https://example.com/web-v2');
    const second = await syncProjects(current().database, [moved]);
    expect(second).toEqual({ ok: true, value: { active: ['web'], archived: ['api'] } });
    const third = await syncProjects(current().database, [moved, project('api')]);
    expect(third).toEqual({ ok: true, value: { active: ['web', 'api'], archived: [] } });
    const found = await rows();
    expect(found.map((row) => [row.slug, row.archived_at === null])).toEqual([
      ['api', false],
      ['web', true],
      ['api', true],
    ]);
    expect(found.find((row) => row.slug === 'web')).toMatchObject({
      path: 'projects/web',
      config_digest: projectDigest(moved),
    });
    expect(projectDigest(moved)).not.toBe(projectDigest(web));
  });

  test('archives every active row when the workspace lists no project', async () => {
    const listed = await syncProjects(current().database, [project('api'), project('web')]);
    expect(listed.ok).toBe(true);
    const emptied = await syncProjects(current().database, []);
    expect(emptied.ok && [...emptied.value.archived].toSorted()).toEqual(['api', 'web']);
  });
});
