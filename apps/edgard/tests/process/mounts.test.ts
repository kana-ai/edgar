import { ProjectFile } from '@edgar/configuration';
import { defineExtension, memorySecrets } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { projectRepositories, withSecrets } from '../../src/process/mounts';

const store = memorySecrets({});

const vault = defineExtension({
  name: 'vault',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  secrets: () => store,
});

describe('withSecrets', () => {
  test('gives every mount the workspace store, and refuses two providers', () => {
    const host = { environment: {}, fetch: async () => new Response(null) };
    const one = withSecrets([vault({}, { id: 'acme-vault' })], host);
    const two = withSecrets([vault({}, { id: 'one' }), vault({}, { id: 'two' })], host);
    expect(one.ok ? one.value.secrets : one.error).toBe(store);
    expect(two).toMatchObject({ ok: false, error: [{ code: 'error_secret_providers_many' }] });
  });
});

describe('projectRepositories', () => {
  test('names each repository of each project as owner/name, with the forge its project file names', () => {
    const project = (name: string, repositories: readonly unknown[]) => ({
      folder: `/w/projects/${name}`,
      file: ProjectFile.parse({ project: { name }, repositories }),
    });
    const projects = [
      project('api', [{ url: 'https://github.com/octo/api.git' }]),
      project('web', [
        { url: 'https://github.com/octo/web', forge: 'oss' },
        { url: 'https://github.com/octo/assets' },
      ]),
    ];
    expect(projectRepositories(projects)).toEqual([
      { project: 'api', repository: 'octo/api', forge: undefined },
      { project: 'web', repository: 'octo/web', forge: 'oss' },
      { project: 'web', repository: 'octo/assets', forge: undefined },
    ]);
  });
});
