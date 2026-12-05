import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { chmod, cp, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { splitDocument } from '../definitions/document';
import type { SkillName } from '../definitions/names';
import { errors } from '../error';
import { readDefinition, readDefinitions } from './loader';
import { parseSkill, type ParsedSkill } from './skill';

/** An opaque handle to one skill: its name and description, a way to read its text when it is used, and a way to copy its folder where a session can read it. */
export interface SkillHandle {
  readonly name: SkillName;
  readonly description: string;
  /** The second and third level headings of the skill's text, read once when the catalog loads. */
  readonly headings: readonly string[];
  readonly read: () => Promise<Result<string, Problems>>;
  /** Copies the skill's whole folder to `<skills>/<name>`, replacing what is there; a link or file in place of `skills` is removed, never followed. */
  readonly copy: (skills: string) => Promise<Result<void, Problem>>;
}

/** Every skill of a workspace, sorted by name. */
export type SkillCatalog = readonly SkillHandle[];

/** The mode of the folders a copy makes, so the session's user reads them through the slot ACL whatever the service's umask. */
const folderMode = 0o755;

/**
 * Leaves a real folder at a path, removing a link or file there first, so nothing is written through a link a session left.
 * shortcut: a session running at the same time in the same slot could swap the folder for a link between this check and the copy; write through no-follow folder handles if sessions of one slot ever run side by side.
 * @param path The folder.
 * @returns Nothing; throws when the file system refuses.
 */
async function realFolder(path: string): Promise<void> {
  const stats = await fromPromise(
    () => lstat(path),
    () => undefined,
  );
  if (stats.ok && stats.value.isDirectory()) return;
  await rm(path, { recursive: true, force: true });
  await mkdir(path, { recursive: true });
  await chmod(path, folderMode);
}

/**
 * Copies one skill folder into a fresh folder beside its target, then swaps it in, so a failed copy leaves the last one whole; a link that leads outside the skill's own folder refuses the copy.
 * @param root The workspace root.
 * @param name The skill, already a safe folder name.
 * @param skills The folder the copy goes in.
 * @returns Nothing, or `error_skill_link_outside` or `error_skill_copy_failed`.
 */
async function copyFolder(
  root: string,
  name: SkillName,
  skills: string,
): Promise<Result<void, Problem>> {
  const failed = (thrown: unknown): Problem =>
    problem(errors, 'error_skill_copy_failed', { skill: name, reason: describeThrown(thrown) });
  const staged = await fromPromise(async () => {
    await realFolder(skills);
    const staging = await mkdtemp(join(skills, `.${name}-`));
    await chmod(staging, folderMode);
    return staging;
  }, failed);
  if (!staged.ok) return staged;
  const source = join(root, 'skills', name);
  const outside: string[] = [];
  const copied = await fromPromise(async () => {
    const own = join(await realpath(root), 'skills', name);
    await cp(source, staged.value, {
      recursive: true,
      dereference: true,
      filter: async (path) => {
        const real = await realpath(path);
        const inside = real === own || real.startsWith(`${own}${sep}`);
        if (!inside) outside.push(relative(source, path) || '.');
        return inside;
      },
    });
    if (outside.length > 0) return;
    await rm(join(skills, name), { recursive: true, force: true });
    await rename(staged.value, join(skills, name));
  }, failed);
  if (copied.ok && outside.length === 0) return ok(undefined);
  const removed = await fromPromise(
    () => rm(staged.value, { recursive: true, force: true }),
    failed,
  );
  if (!removed.ok) return removed;
  if (!copied.ok) return copied;
  return err(
    problem(errors, 'error_skill_link_outside', { skill: name, paths: outside.join(', ') }),
  );
}

/**
 * Builds the handle of one skill; its path stays inside the handle.
 * @param root The workspace root.
 * @param frontmatter The skill's front matter and headings.
 * @returns The handle.
 */
function handleOf(root: string, frontmatter: ParsedSkill): SkillHandle {
  const folder = `skills/${frontmatter.name}`;
  return {
    name: frontmatter.name,
    description: frontmatter.description,
    headings: frontmatter.headings,
    read: async () => {
      const text = await readDefinition(root, folder, 'SKILL.md');
      if (!text.ok) return text;
      const document = splitDocument(`${folder}/SKILL.md`, text.value);
      return document.ok ? ok(document.value.body) : document;
    },
    copy: (skills) => copyFolder(root, frontmatter.name, skills),
  };
}

/**
 * Loads the shared skill catalog from `skills/<name>/SKILL.md`, reading only front matter; sorted by name.
 * @param root The workspace root.
 * @returns The catalog, or every problem found.
 */
export async function loadSkills(root: string): Promise<Result<SkillCatalog, Problems>> {
  const entries = await readDefinitions(root, 'skills', 'SKILL.md');
  if (!entries.ok) return entries;
  const parsed = entries.value.map((entry) => parseSkill(entry.file, entry.folder, entry.text));
  const problems = parsed.flatMap((result) => (result.ok ? [] : result.error));
  if (problems.length > 0) return err(problems);
  return ok(
    parsed
      .flatMap((result) => (result.ok ? [handleOf(root, result.value)] : []))
      .toSorted((left, right) => left.name.localeCompare(right.name)),
  );
}
