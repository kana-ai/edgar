import { describe, expect, test } from 'bun:test';
import { ProjectFile } from '../../src/schema/files';
import { forgeProblems, repositoryForge, repositoryPrivate } from '../../src/workspace/forges';

/**
 * Builds a project whose one repository names the given keys.
 * @param keys The repository's keys besides its URL.
 * @returns The project.
 */
function projectWith(keys: Readonly<Record<string, unknown>> = {}) {
  const file = ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/acme/web', ...keys }],
  });
  return { file };
}

describe('repositoryForge', () => {
  test('picks the forge the repository names, among several', () => {
    const { file } = projectWith({ forge: 'github-public' });
    const [repository] = file.repositories;
    if (repository === undefined) throw new Error('the project has no repository');
    expect(repositoryForge('web', repository, ['github', 'github-public'])).toEqual({
      ok: true,
      value: 'github-public',
    });
  });

  test('picks the only forge for a repository that names none, and none when no forge is mounted', () => {
    const [repository] = projectWith().file.repositories;
    if (repository === undefined) throw new Error('the project has no repository');
    expect(repositoryForge('web', repository, ['github'])).toEqual({ ok: true, value: 'github' });
    expect(repositoryForge('web', repository, [])).toEqual({ ok: true, value: undefined });
  });

  test('refuses a named mount that is no forge, and no name with two forges', () => {
    const [named] = projectWith({ forge: 'linear' }).file.repositories;
    const [plain] = projectWith().file.repositories;
    if (named === undefined || plain === undefined)
      throw new Error('the project has no repository');
    expect(repositoryForge('web', named, ['github'])).toMatchObject({
      ok: false,
      error: { code: 'error_repository_forge_unknown', kind: 'invalid' },
    });
    expect(repositoryForge('web', plain, ['github', 'github-public'])).toMatchObject({
      ok: false,
      error: { code: 'error_repository_forge_unnamed', kind: 'invalid' },
    });
  });
});

describe('forgeProblems', () => {
  test('lists one problem per repository whose forge cannot be picked', () => {
    const projects = [projectWith(), projectWith({ forge: 'github-public' })];
    expect(forgeProblems(projects, ['github', 'github-public']).map((found) => found.code)).toEqual(
      ['error_repository_forge_unnamed'],
    );
    expect(forgeProblems(projects, ['github'])).toMatchObject([
      { code: 'error_repository_forge_unknown' },
    ]);
  });
});

describe('repositoryPrivate', () => {
  test('is true only when the first repository sets private', () => {
    const of = (repositories: readonly { readonly private: boolean }[]) =>
      repositoryPrivate({ file: { repositories } });
    expect([
      of([{ private: true }, { private: false }]),
      of([{ private: false }, { private: true }]),
      of([]),
    ]).toEqual([true, false, false]);
  });
});
