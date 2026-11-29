import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skillName } from '@edgar/core';
import { edgarRootOf, loadProjectSkills, loadRegistry } from '../../src/definitions/registry';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/**
 * Makes a temporary workspace holding the given files.
 * @param files The files' text by path under the root.
 * @returns The workspace root.
 */
async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-agents-'));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) await Bun.write(join(root, path), text);
  return root;
}

/**
 * Builds an AGENT.md naming skills.
 * @param name The agent's name.
 * @param skills The skills it names.
 * @returns The file's text.
 */
function agentText(name: string, skills: readonly string[]): string {
  return [
    '---',
    `name: ${name}`,
    'description: An agent.',
    'runtime: codex',
    'model: gpt-5',
    `skills: [${skills.join(', ')}]`,
    'memory: {}',
    '---',
    'Instructions.',
  ].join('\n');
}

const rules = '---\nname: workspace-rules\ndescription: Rules.\n---\nFollow them.\n';

/**
 * Builds a SKILL.md.
 * @param name The skill's name.
 * @returns The file's text.
 */
function skillText(name: string): string {
  return `---\nname: ${name}\ndescription: A skill.\n---\nDo it.\n`;
}

/**
 * Makes an empty folder that stands for Edgar's built-in skills.
 * @returns Its path.
 */
async function empty(): Promise<string> {
  return workspace({});
}

describe('loadRegistry', () => {
  test('lists agents by name with the skills they name', async () => {
    const root = await workspace({
      'agents/triage/AGENT.md': agentText('triage', ['workspace-rules']),
      'agents/assistant/AGENT.md': agentText('assistant', []),
      'skills/workspace-rules/SKILL.md': rules,
    });
    const registry = await loadRegistry(root, { builtIn: await empty() });
    expect(registry).toMatchObject({ ok: true, value: { skills: [{ name: 'workspace-rules' }] } });
    expect(registry.ok ? registry.value.agents.map((agent) => agent.file) : []).toEqual([
      'agents/assistant/AGENT.md',
      'agents/triage/AGENT.md',
    ]);
  });

  test('an agent naming an unknown skill fails at load with the close match', async () => {
    const root = await workspace({
      'agents/triage/AGENT.md': agentText('triage', ['workspace-rule']),
      'skills/workspace-rules/SKILL.md': rules,
    });
    const registry = await loadRegistry(root, { builtIn: await empty() });
    expect(
      registry.ok
        ? []
        : registry.error.map((entry) => [entry.code, entry.fix.includes('"workspace-rules"')]),
    ).toEqual([['error_skill_unknown', true]]);
  });

  test('collects the problems of every file at once', async () => {
    const root = await workspace({
      'agents/one/AGENT.md': 'no front matter',
      'agents/two/AGENT.md': agentText('three', []),
    });
    const registry = await loadRegistry(root, { builtIn: await empty() });
    expect(registry.ok ? [] : registry.error.map((entry) => entry.code)).toEqual([
      'error_frontmatter_missing',
      'error_name_mismatch',
    ]);
  });

  test('a workspace with no agents or skills folder has an empty registry', async () => {
    expect(await loadRegistry(await workspace({}), { builtIn: await empty() })).toEqual({
      ok: true,
      value: { agents: [], skills: [] },
    });
  });

  test("loads Edgar's built-in skills beneath the workspace's, so an agent may name them", async () => {
    const builtIn = await workspace({
      'skills/edgar-security/SKILL.md': skillText('edgar-security'),
    });
    const root = await workspace({
      'agents/reviewer/AGENT.md': agentText('reviewer', ['edgar-security', 'workspace-rules']),
      'skills/workspace-rules/SKILL.md': rules,
    });
    const registry = await loadRegistry(root, { builtIn });
    expect(registry.ok ? registry.value.skills.map((skill) => String(skill.name)) : []).toEqual([
      'edgar-security',
      'workspace-rules',
    ]);
    const handle = registry.ok ? registry.value.skills[0] : undefined;
    expect(await handle?.read()).toEqual({ ok: true, value: 'Do it.\n' });
  });

  test('refuses a workspace skill under the reserved edgar name', async () => {
    const root = await workspace({
      'skills/edgar-security/SKILL.md': skillText('edgar-security'),
      'skills/edgar/SKILL.md': skillText('edgar'),
    });
    const registry = await loadRegistry(root, { builtIn: await empty() });
    expect(registry.ok ? [] : registry.error.map((entry) => entry.code)).toEqual([
      'error_skill_reserved',
      'error_skill_reserved',
    ]);
  });

  test('gives every agent the forced skills first, once each', async () => {
    const root = await workspace({
      'agents/triage/AGENT.md': agentText('triage', ['workspace-rules', 'standards']),
      'agents/assistant/AGENT.md': agentText('assistant', []),
      'skills/workspace-rules/SKILL.md': rules,
      'skills/standards/SKILL.md': skillText('standards'),
    });
    const registry = await loadRegistry(root, {
      builtIn: await empty(),
      forced: [skillName.parse('standards')],
    });
    expect(
      registry.ok ? registry.value.agents.map((agent) => agent.frontmatter.skills.map(String)) : [],
    ).toEqual([['standards'], ['standards', 'workspace-rules']]);
  });

  test('refuses a forced skill the catalog lacks, and an agent the forced skills push past the limit', async () => {
    const many = Array.from({ length: 32 }, (_value, index) => `skill-${index}`);
    const files = Object.fromEntries(
      many.map((name) => [`skills/${name}/SKILL.md`, skillText(name)]),
    );
    const root = await workspace({
      ...files,
      'agents/wide/AGENT.md': agentText('wide', many),
      'skills/standards/SKILL.md': skillText('standards'),
    });
    const registry = await loadRegistry(root, {
      builtIn: await empty(),
      forced: [skillName.parse('standards'), skillName.parse('standard')],
    });
    expect(registry.ok ? [] : registry.error.map((entry) => entry.code)).toEqual([
      'error_skill_unknown',
      'error_agent_skills_exceeded',
    ]);
  });
});

describe('edgarRootOf', () => {
  test('is the release folder above bin/ inside a compiled binary', () => {
    expect(edgarRootOf('file:///$bunfs/root/edgard', '/srv/e/releases/abc1234/bin/edgard')).toBe(
      '/srv/e/releases/abc1234',
    );
  });

  test('is the repository root four folders above the module from source', () => {
    expect(
      edgarRootOf('file:///work/edgar/packages/agents/src/definitions/registry.ts', '/usr/bin/bun'),
    ).toBe('/work/edgar/');
  });
});

describe('loadProjectSkills', () => {
  test("keeps each project's own skills apart, and leaves out a project with none", async () => {
    const root = await workspace({
      'skills/workspace-rules/SKILL.md': rules,
      'projects/api/skills/api-services/SKILL.md': skillText('api-services'),
      'projects/web/edgar.toml': '',
    });
    const shared = await loadRegistry(root, { builtIn: await empty() });
    if (!shared.ok) throw new Error('the shared skills did not load');
    const loaded = await loadProjectSkills(
      [
        { name: 'api', folder: join(root, 'projects/api') },
        { name: 'web', folder: join(root, 'projects/web') },
      ],
      shared.value.skills,
    );
    if (!loaded.ok) throw new Error('the project skills did not load');
    expect([...loaded.value.keys()]).toEqual(['api']);
    expect(loaded.value.get('api')?.map((skill) => skill.name)).toEqual([
      skillName.parse('api-services'),
    ]);
  });

  test.each([
    ['error_skill_project_shadowed', 'workspace-rules'],
    ['error_skill_reserved', 'edgar-facts'],
  ])('refuses %s for a project skill named %s', async (code, name) => {
    const root = await workspace({
      'skills/workspace-rules/SKILL.md': rules,
      [`projects/api/skills/${name}/SKILL.md`]: skillText(name),
    });
    const shared = await loadRegistry(root, { builtIn: await empty() });
    if (!shared.ok) throw new Error('the shared skills did not load');
    expect(
      await loadProjectSkills(
        [{ name: 'api', folder: join(root, 'projects/api') }],
        shared.value.skills,
      ),
    ).toMatchObject({ ok: false, error: [{ code }] });
  });
});
