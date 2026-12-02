import { defineExtension } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { ProjectFile } from '../../src/schema/files';
import { settingsProblems } from '../../src/workspace/settings';

const base = {
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
};

const shots = defineExtension({
  ...base,
  name: 'shots',
  project: z.strictObject({ enabled: z.boolean().default(true), pages: z.array(z.string()) }),
});

const plain = defineExtension({ ...base, name: 'plain' });

/**
 * Builds a project with the given settings.
 * @param extensions Its settings by mount id.
 * @returns The project.
 */
function projectWith(extensions: Readonly<Record<string, unknown>>) {
  return {
    file: ProjectFile.parse({
      project: { name: 'web' },
      repositories: [{ url: 'https://example.com/acme/web' }],
      extensions,
    }),
  };
}

/**
 * Names the problems of some settings.
 * @param extensions The settings by mount id.
 * @returns The codes.
 */
function codesOf(extensions: Readonly<Record<string, unknown>>): string[] {
  const mounts = [shots({}, { id: 'pictures' }), plain()];
  return settingsProblems([projectWith({}), projectWith(extensions)], mounts).map(
    (found) => found.code,
  );
}

describe('settingsProblems', () => {
  test('finds none in settings the mount takes, or without any', () => {
    expect(codesOf({ pictures: { pages: ['/a'] } })).toEqual([]);
    expect(codesOf({})).toEqual([]);
  });

  test('refuses a mount that is not there, its extension name, and one that takes no settings', () => {
    expect(codesOf({ nowhere: {} })).toEqual(['error_project_extension_unknown']);
    expect(codesOf({ shots: { pages: [] } })).toEqual(['error_project_extension_unknown']);
    expect(codesOf({ plain: {} })).toEqual(['error_project_extension_unknown']);
  });

  test('refuses an unknown key and a wrong value, each named with its project and table', () => {
    expect(codesOf({ pictures: { pages: [], other: 1 } })).toEqual(['error_unknown_key']);
    expect(codesOf({ pictures: { pages: 'a', enabled: 1 } })).toEqual([
      'error_invalid_value',
      'error_invalid_value',
    ]);
    const [found] = settingsProblems(
      [projectWith({ pictures: {} })],
      [shots({}, { id: 'pictures' })],
    );
    expect(found?.message).toContain('projects/web/edgar.toml: [extensions.pictures]');
  });
});
