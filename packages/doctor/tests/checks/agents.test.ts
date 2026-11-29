import { ProjectFile, WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok, skillName } from '@edgar/core';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAgents } from '../../src/checks/agents';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/**
 * Makes a workspace whose project api holds one skill of its own.
 * @param skill The project skill's name.
 * @returns The workspace.
 */
async function withProjectSkill(skill: string): Promise<Workspace> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-doctor-'));
  folders.push(root);
  const folder = join(root, 'projects', 'api');
  await Bun.write(
    join(folder, 'skills', skill, 'SKILL.md'),
    `---\nname: ${skill}\ndescription: Facts.\n---\nRead them.\n`,
  );
  const file = ProjectFile.parse({
    project: { name: 'api' },
    repositories: [{ url: 'https://example.com/acme/api' }],
  });
  return { ...workspace, root, projects: [{ folder, file }] };
}

/** A shared catalog holding one skill, team-rules. */
const shared = () =>
  Promise.resolve(
    ok({
      agents: [],
      skills: [
        {
          name: skillName.parse('team-rules'),
          description: 'Rules.',
          read: () => Promise.resolve(ok('')),
          copy: () => Promise.resolve(ok(undefined)),
        },
      ],
    }),
  );

describe('checkAgents', () => {
  test("lists each project's own skills", async () => {
    expect(
      (await checkAgents(await withProjectSkill('api-services'), shared)).checks,
    ).toContainEqual({
      name: 'project skills',
      status: 'pass',
      detail: 'api: api-services',
    });
  });

  test('fails a project skill that takes a shared skill name', async () => {
    expect((await checkAgents(await withProjectSkill('team-rules'), shared)).checks).toMatchObject([
      { name: 'skills', status: 'fail', code: 'error_skill_project_shadowed' },
    ]);
  });

  test('lists no agents and no skills for a workspace without them', async () => {
    const empty = () => Promise.resolve(ok({ agents: [], skills: [] }));
    expect((await checkAgents(workspace, empty)).checks).toEqual([
      { name: 'agents', status: 'pass', detail: 'none' },
      { name: 'skills', status: 'pass', detail: 'none' },
    ]);
  });

  test('fails with the fix of every problem the registry found', async () => {
    const broken = () =>
      Promise.resolve(
        err([
          {
            code: 'error_skill_unknown' as const,
            kind: 'not_found' as const,
            message: 'agents/a/AGENT.md names the skill "x"',
            fix: 'Add skills/x/SKILL.md.',
          },
        ]),
      );
    expect((await checkAgents(workspace, broken)).checks).toEqual([
      {
        name: 'agents',
        status: 'fail',
        detail: 'agents/a/AGENT.md names the skill "x"',
        fix: 'Add skills/x/SKILL.md.',
        code: 'error_skill_unknown',
      },
    ]);
  });

  test('skips when the workspace did not load', async () => {
    expect((await checkAgents(undefined)).checks).toMatchObject([
      { name: 'agents', status: 'skip' },
    ]);
  });
});
