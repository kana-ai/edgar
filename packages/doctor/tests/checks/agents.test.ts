import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkAgents } from '../../src/checks/agents';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};

describe('checkAgents', () => {
  test('lists no agents and no skills for a workspace without them', async () => {
    const empty = () => Promise.resolve(ok({ agents: [], skills: [] }));
    expect(await checkAgents(workspace, empty)).toEqual([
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
    expect(await checkAgents(workspace, broken)).toEqual([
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
    expect(await checkAgents(undefined)).toMatchObject([{ name: 'agents', status: 'skip' }]);
  });
});
