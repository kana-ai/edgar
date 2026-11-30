import { ok, type Problem, type Result } from '@edgar/core';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fragmentOf, releasedChangelog, type Fragment } from '../plan/changelog';
import { io } from './assemble';

/**
 * Reads every change file under `changes/`, by file name; its README is not one.
 * @param folder The `changes/` folder.
 * @returns The fragments, or the first problem.
 */
async function fragmentsOf(folder: string): Promise<Result<readonly Fragment[], Problem>> {
  const listed = await io(`list ${folder}`, () => readdir(folder));
  if (!listed.ok) return listed;
  const names = listed.value.filter((name) => name.endsWith('.md') && name !== 'README.md');
  const fragments: Fragment[] = [];
  for (const name of names.toSorted()) {
    const read = await io(`read ${name}`, () => Bun.file(join(folder, name)).text());
    if (!read.ok) return read;
    const fragment = fragmentOf(name, read.value);
    if (!fragment.ok) return fragment;
    fragments.push(fragment.value);
  }
  return ok(fragments);
}

/**
 * Writes the release of VERSION into CHANGELOG.md from its Unreleased entries and the change files, then deletes the change files.
 * @param root The repository root.
 * @param version The version, such as `1.2.3`.
 * @param date The release date, as YYYY-MM-DD.
 * @returns The paths written and deleted, or the first problem.
 */
export async function releaseChangelog(
  root: string,
  version: string,
  date: string,
): Promise<Result<readonly string[], Problem>> {
  const folder = join(root, 'changes');
  const path = join(root, 'CHANGELOG.md');
  const fragments = await fragmentsOf(folder);
  if (!fragments.ok) return fragments;
  const changelog = await io(`read ${path}`, () => Bun.file(path).text());
  if (!changelog.ok) return changelog;
  const released = releasedChangelog(changelog.value, fragments.value, version, date);
  if (!released.ok) return released;
  const deleted = fragments.value.map((fragment) => join(folder, fragment.name));
  const written = await io(`write ${path}`, async () => {
    await Bun.write(path, released.value);
    for (const file of deleted) await rm(file);
  });
  return written.ok ? ok([path, ...deleted]) : written;
}
