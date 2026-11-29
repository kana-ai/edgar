import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkScripts } from '../../src/checks/workspace';

const root = await mkdtemp(join(tmpdir(), 'edgar-doctor-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Builds a loaded workspace at the test root.
 * @param scripts Its `[checks] scripts` folder, if any.
 * @returns The workspace.
 */
function workspaceWith(scripts?: string): Workspace {
  const file = WorkspaceFile.parse({
    workspace: { name: 'acme' },
    ...(scripts === undefined ? {} : { checks: { scripts } }),
  });
  return { root, file, projects: [] };
}

describe('checkScripts', () => {
  test('says nothing when the workspace names no scripts folder, or did not load', async () => {
    expect(await checkScripts(workspaceWith())).toEqual([]);
    expect(await checkScripts(undefined)).toEqual([]);
  });

  test('passes when the scripts folder is a real folder of the workspace', async () => {
    await mkdir(join(root, 'bin'));
    expect(await checkScripts(workspaceWith('bin'))).toMatchObject([
      { name: 'scripts', status: 'pass' },
    ]);
  });

  test('fails when the scripts folder is missing or is a link', async () => {
    await symlink(join(root, 'bin'), join(root, 'tools'));
    for (const folder of ['absent', 'tools'])
      expect(await checkScripts(workspaceWith(folder))).toMatchObject([
        { name: 'scripts', status: 'fail', code: 'error_check_scripts_missing' },
      ]);
  });
});
