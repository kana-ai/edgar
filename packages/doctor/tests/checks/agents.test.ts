import { ProjectFile, WorkspaceFile, type Workspace } from '@edgar/configuration';
import { parseAgent, type AgentDefinition } from '@edgar/agents';
import { err, ok, skillName } from '@edgar/core';
import { defineRuntime } from '@edgar/runtime';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAgents, checkModes, checkRuntimes } from '../../src/checks/agents';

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
          headings: [],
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

/**
 * Reads an agent that runs on a runtime.
 * @param name The agent's name.
 * @param runtime The runtime it names.
 * @returns The agent.
 */
function agentOn(name: string, runtime: string, tools: readonly string[] = []): AgentDefinition {
  const listed = tools.length === 0 ? '' : `tools: [${tools.join(', ')}]\n`;
  const text = `---\nname: ${name}\ndescription: Works.\nruntime: ${runtime}\nmodel: sonnet\n${listed}memory: {}\n---\nWork.\n`;
  const parsed = parseAgent(`agents/${name}/AGENT.md`, name, text);
  if (!parsed.ok) throw new Error(parsed.error.map((found) => found.code).join(', '));
  return parsed.value;
}

describe('checkRuntimes', () => {
  const acme = {
    runtime: defineRuntime({
      name: 'acme-agent',
      capabilities: { resume: false, preToolHook: false, osSandboxOnly: true },
      create: () => err({ code: 'error_unused', kind: 'internal', message: '', fix: '' }),
    }),
  };

  test('names the runtimes when mounted extensions, or EDGAR itself, provide them all', () => {
    const agents = [agentOn('coder', 'acme-agent'), agentOn('reader', 'edgar')];
    expect(checkRuntimes(agents, [{ runtime: undefined }, acme])).toEqual([
      { name: 'agent runtimes', status: 'pass', detail: 'acme-agent, edgar' },
    ]);
  });

  test('warns of each agent on a runtime no mounted extension provides', () => {
    const agents = [agentOn('coder', 'acme-agnet'), agentOn('reader', 'acme-agent')];
    expect(checkRuntimes(agents, [acme])).toMatchObject([
      {
        name: 'agent runtimes',
        status: 'warn',
        code: 'error_agent_runtime_missing',
        detail:
          'Agent coder runs on acme-agnet, and no mounted extension provides it, so its sessions cannot start.',
      },
    ]);
  });

  test('skips until the agents and the extensions load', () => {
    expect([checkRuntimes(undefined, [acme]), checkRuntimes([], undefined)]).toMatchObject([
      [{ status: 'skip' }],
      [{ status: 'skip' }],
    ]);
  });
});

describe('checkModes', () => {
  const withModes = (modes: Record<string, readonly string[]>): Workspace => ({
    ...workspace,
    file: WorkspaceFile.parse({ workspace: { name: 'team' }, modes }),
  });

  test('warns of an agent tool no mode allows, so a session that silently lacks it is caught', () => {
    const agents = [agentOn('triage', 'edgar', ['fs.read', 'github__search_code'])];
    expect(checkModes(workspace, agents)).toMatchObject([
      {
        name: 'agent tools',
        status: 'warn',
        code: 'error_agent_tool_unallowed',
        detail:
          'Agent triage lists github__search_code, and no run mode allows them, so its sessions never hold them.',
      },
    ]);
  });

  test('passes once a mode allows every tool an agent lists, and skips until the agents load', () => {
    const agents = [agentOn('triage', 'edgar', ['fs.read', 'github__search_code'])];
    const allowed = withModes({ feeder_team: ['fs.read', 'github__search_code'] });
    expect(checkModes(allowed, agents)).toMatchObject([{ status: 'pass' }]);
    expect(checkModes(workspace, undefined)).toMatchObject([{ status: 'skip' }]);
  });

  test('counts no tool only the interactive mode allows, since no card run uses that mode', () => {
    const agents = [agentOn('triage', 'edgar', ['github__search_code'])];
    const chat = withModes({ interactive: ['github__search_code'] });
    expect(checkModes(chat, agents)).toMatchObject([{ status: 'warn' }]);
  });
});
