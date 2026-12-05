import { afterAll, describe, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkills, type SkillHandle } from '../../src/skills/catalog';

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
 * Builds a SKILL.md.
 * @param name The skill's name.
 * @param body The skill's text.
 * @returns The file's text.
 */
function skillText(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: The ${name} skill.\n---\n${body}`;
}

describe('loadSkills', () => {
  test('sorts the catalog and hands out handles that hold no path', async () => {
    const root = await workspace({
      'skills/review/SKILL.md': skillText('review', 'Review.'),
      'skills/plan/SKILL.md': skillText('plan', 'Plan.'),
    });
    const catalog = await loadSkills(root);
    const handles = catalog.ok ? catalog.value : [];
    expect(handles.map((handle) => String(handle.name))).toEqual(['plan', 'review']);
    expect(
      handles.map((handle) =>
        Object.keys(handle).toSorted((left, right) => left.localeCompare(right)),
      ),
    ).toEqual([
      ['copy', 'description', 'headings', 'name', 'read'],
      ['copy', 'description', 'headings', 'name', 'read'],
    ]);
  });

  test('keeps the section headings of a skill and skips a heading inside a code fence', async () => {
    const body = [
      '# Title',
      '## Setup',
      'Text.',
      '### Fast path ###',
      '```md',
      '## Not a heading',
      '```',
      '#### Too deep',
      '## Finish',
    ].join('\n');
    const root = await workspace({ 'skills/plan/SKILL.md': skillText('plan', body) });
    const catalog = await loadSkills(root);
    const [handle] = catalog.ok ? catalog.value : [];
    expect(handle?.headings).toEqual(['Setup', 'Fast path', 'Finish']);
  });

  test('reads the text only when the skill is used', async () => {
    const root = await workspace({ 'skills/plan/SKILL.md': skillText('plan', 'First.') });
    const catalog = await loadSkills(root);
    await Bun.write(join(root, 'skills/plan/SKILL.md'), skillText('plan', 'Second.'));
    const [handle] = catalog.ok ? catalog.value : [];
    expect(await handle?.read()).toEqual({ ok: true, value: 'Second.' });
  });

  test('refuses a skill whose name differs from its folder', async () => {
    const root = await workspace({ 'skills/plan/SKILL.md': skillText('planning', 'Plan.') });
    expect(await loadSkills(root)).toMatchObject({
      ok: false,
      error: [{ code: 'error_name_mismatch' }],
    });
  });
});

/**
 * Loads the one skill of a workspace.
 * @param root The workspace root.
 * @returns Its handle.
 */
async function onlySkill(root: string): Promise<SkillHandle> {
  const catalog = await loadSkills(root);
  const [handle] = catalog.ok ? catalog.value : [];
  if (handle === undefined) throw new Error('the workspace has no skill');
  return handle;
}

/**
 * Lists every file under a folder with its text.
 * @param folder The folder.
 * @returns The text by relative path, sorted.
 */
async function tree(folder: string): Promise<Readonly<Record<string, string>>> {
  const names = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = names
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .toSorted();
  const texts = await Promise.all(files.map((path) => readFile(join(folder, path), 'utf8')));
  return Object.fromEntries(files.map((path, index) => [path, texts[index] ?? '']));
}

describe('SkillHandle.copy', () => {
  test('copies the whole skill folder, and a link that stays inside it as the file it names', async () => {
    const root = await workspace({
      'skills/plan/SKILL.md': skillText('plan', 'Plan.'),
      'skills/plan/steps/one.md': 'One.',
    });
    await symlink('steps/one.md', join(root, 'skills/plan/first.md'));
    const skills = join(root, 'home/skills');
    expect(await (await onlySkill(root)).copy(skills)).toEqual({ ok: true, value: undefined });
    expect(await tree(join(skills, 'plan'))).toEqual({
      'SKILL.md': skillText('plan', 'Plan.'),
      'first.md': 'One.',
      'steps/one.md': 'One.',
    });
    expect(await readdir(skills)).toEqual(['plan']);
  });

  test('replaces the last copy, dropping files the skill no longer has', async () => {
    const root = await workspace({ 'skills/plan/SKILL.md': skillText('plan', 'First.') });
    const skills = join(root, 'home/skills');
    const handle = await onlySkill(root);
    await handle.copy(skills);
    await Bun.write(join(skills, 'plan/stale.md'), 'Stale.');
    await Bun.write(join(root, 'skills/plan/SKILL.md'), skillText('plan', 'Second.'));
    expect((await handle.copy(skills)).ok).toBe(true);
    expect(await tree(join(skills, 'plan'))).toEqual({ 'SKILL.md': skillText('plan', 'Second.') });
  });

  test('refuses a link that leads outside the skill folder and leaves no partial copy', async () => {
    const root = await workspace({
      'skills/plan/SKILL.md': skillText('plan', 'Plan.'),
      '.env': 'SECRET=1',
    });
    await symlink(join(root, '.env'), join(root, 'skills/plan/env.md'));
    const skills = join(root, 'home/skills');
    expect(await (await onlySkill(root)).copy(skills)).toMatchObject({
      ok: false,
      error: {
        code: 'error_skill_link_outside',
        message: 'skills/plan holds links that lead outside its folder: env.md.',
      },
    });
    expect(await readdir(skills)).toEqual([]);
  });

  test('replaces a link a session left in place of the skills folder instead of writing through it', async () => {
    const root = await workspace({ 'skills/plan/SKILL.md': skillText('plan', 'Plan.') });
    const elsewhere = join(root, 'elsewhere');
    await mkdir(elsewhere);
    await mkdir(join(root, 'home'));
    await symlink(elsewhere, join(root, 'home/skills'));
    expect((await (await onlySkill(root)).copy(join(root, 'home/skills'))).ok).toBe(true);
    expect((await lstat(join(root, 'home/skills'))).isSymbolicLink()).toBe(false);
    expect(await readdir(elsewhere)).toEqual([]);
    expect(await readdir(join(root, 'home/skills'))).toEqual(['plan']);
  });
});
