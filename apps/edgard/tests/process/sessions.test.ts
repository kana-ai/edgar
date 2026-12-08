import { loadWorkspace, ProjectFile } from '@edgar/configuration';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, Secret, type GitAccess, type LogSource } from '@edgar/core';
import { z } from 'zod';
import {
  catalogsOf,
  declaredOf,
  gitOptions,
  projectLogs,
  projectStageProblems,
  workflowKnobProblems,
} from '../../src/process/sessions';

const access: GitAccess = {
  host: 'git.example.com',
  username: 'edgar',
  token: async () => ok(new Secret('example-token')),
};

describe('gitOptions', () => {
  test('gives git the sign-in of the first mounted forge that offers one, and asks for its token only then', async () => {
    let asked = 0;
    const counted: GitAccess = {
      ...access,
      token: () => {
        asked += 1;
        return access.token();
      },
    };
    const forges = new Map([
      ['public', {}],
      ['main', { git: counted }],
      ['second', { git: { ...access, host: 'other.example.com' } }],
    ]);
    const options = gitOptions(forges);
    expect([options.credentials?.host, options.credentials?.username, asked]).toEqual([
      'git.example.com',
      'edgar',
      0,
    ]);
    const token = await options.credentials?.token();
    expect([token?.ok === true ? token.value.reveal() : token?.error.code, asked]).toEqual([
      'example-token',
      1,
    ]);
  });

  test('gives git no credentials when no forge offers a sign-in', () => {
    expect(gitOptions(new Map())).toEqual({});
    expect(gitOptions(new Map([['public', {}]]))).toEqual({});
  });
});

describe('projectLogs', () => {
  const source: LogSource = { read: () => Promise.reject(new Error('unused')) };
  const investigate = [
    { source: 'docker', tracker: 'linear', agent: true },
    { source: 'uptime', tracker: 'linear', agent: true },
    { source: 'filed', tracker: 'linear', agent: false },
  ];
  const projects = [
    { file: { project: { name: 'shop' }, repositories: [{ private: true }], investigate } },
    { file: { project: { name: 'site' }, repositories: [{ private: true }], investigate: [] } },
    { file: { project: { name: 'blog' }, repositories: [{ private: false }], investigate } },
  ];

  test("gives a project the sources its [[investigate]] entries read with an agent that have a logs slot, and no other project's", () => {
    const built = new Map([
      ['docker', source],
      ['filed', source],
    ]);
    const logs = projectLogs(projects, built);
    expect(logs('shop')).toEqual([{ source: 'docker', tracker: 'linear', logs: source }]);
    expect([logs('site'), logs('gone')]).toEqual([[], []]);
  });

  test('gives a public project no log source, so its public pull request never shows a log line', () => {
    expect(projectLogs(projects, new Map([['docker', source]]))('blog')).toEqual([]);
  });
});

describe('projectStageProblems', () => {
  const running = { approval: 'none', enabled: true } as const;

  test('stops the start on a stage agent no AGENT.md defines, and on a required stage turned off', () => {
    const projects = [
      { file: { project: { name: 'shop' }, stages: { review: { ...running, agent: 'ghost' } } } },
      { file: { project: { name: 'site' }, stages: { plan: { ...running, enabled: false } } } },
    ];
    expect(
      projectStageProblems(projects, new Set(['reviewer'])).map((found) => found.code),
    ).toEqual(['error_stage_agent_unknown', 'error_stage_required']);
  });

  test('lets a project start whose stage agents are loaded', () => {
    const projects = [
      {
        file: { project: { name: 'shop' }, stages: { review: { ...running, agent: 'reviewer' } } },
      },
    ];
    expect(projectStageProblems(projects, new Set(['reviewer']))).toEqual([]);
  });
});

describe('workflowKnobProblems', () => {
  test('stops the start on a knob edgar.toml or a project file sets that card.to-pr does not take', () => {
    const workspace = {
      file: { workflows: { 'card.to-pr': { branch_prefix: 'bot/' } } },
      projects: [
        {
          file: {
            project: { name: 'shop' },
            workflows: { 'card.to-pr': { review_growth_ratio: 0 } },
          },
        },
      ],
    };
    const found = workflowKnobProblems(workspace);
    expect(found.map((entry) => entry.code)).toEqual([
      'error_workflow_knob_invalid',
      'error_workflow_knob_invalid',
    ]);
    expect(found[1]?.message).toContain('projects/shop/edgar.toml');
  });

  test('lets a workspace start whose knobs card.to-pr takes', () => {
    const workspace = {
      file: { workflows: { 'card.to-pr': { review_growth_ratio: 2 } } },
      projects: [
        {
          file: {
            project: { name: 'shop' },
            workflows: { 'card.to-pr': { review_extra_files: 4 } },
          },
        },
      ],
    };
    expect(workflowKnobProblems(workspace)).toEqual([]);
  });
});

describe('catalogsOf', () => {
  const roots: string[] = [];

  afterAll(async () => {
    await Promise.all(roots.map((root) => rm(root, { recursive: true })));
  });

  /**
   * Loads the catalogs of a workspace with one mode, whose mounts offer one tool.
   * @param tools The tools the mode lists.
   * @returns The catalogs, or the problems.
   */
  async function catalogsWith(tools: string) {
    const root = await mkdtemp(join(tmpdir(), 'edgar-catalogs-'));
    roots.push(root);
    await Bun.write(
      join(root, 'edgar.toml'),
      `[workspace]\nname = "team"\n[modes]\nfeeder_team = [${tools}]\n`,
    );
    const workspace = await loadWorkspace(root);
    if (!workspace.ok) throw new Error('the workspace did not load');
    return catalogsOf(workspace.value, [
      {
        name: 'vendor__look',
        description: 'Looks one thing up.',
        input: z.strictObject({}),
        inputSchema: {},
        run: async () => ok('found'),
      },
    ]);
  }

  test('stops the start on a tool a mode names that no mount offers', async () => {
    expect(await catalogsWith('"fs.read", "vendor__serch"')).toMatchObject({
      ok: false,
      error: [{ code: 'error_session_tool_unmounted' }],
    });
  });

  test('lets a workspace start whose modes name tools the mounts offer', async () => {
    expect(await catalogsWith('"fs.read", "vendor__look"')).toMatchObject({ ok: true });
  });
});

describe('declaredOf', () => {
  test('a setup line runs without the judge, like a check line', () => {
    const file = ProjectFile.parse({
      project: { name: 'api' },
      repositories: [{ url: 'https://github.com/octo/api.git' }],
      checks: [{ name: 'unit-tests', run: 'yarn test', cwd: 'web' }],
      setup: [{ name: 'install', run: 'yarn install --immutable', writes: 'checkout' }],
    });
    expect(declaredOf({ folder: '/w/projects/api', file })).toEqual([
      { run: 'yarn test', cwd: 'web' },
      { run: 'yarn install --immutable', cwd: undefined },
    ]);
  });
});
