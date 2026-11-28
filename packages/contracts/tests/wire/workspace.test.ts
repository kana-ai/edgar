import { describe, expect, it } from 'bun:test';
import { Extensions } from '../../src/index';

const github = {
  name: 'github',
  version: '1.0.0',
  importFrom: '@edgar/extension-github',
  exportName: 'github',
  optionsRequired: true,
  variables: [{ name: 'GITHUB_TOKEN' }, { name: 'GITHUB_URL', set: false }],
  hosts: ['api.github.com'],
};

describe('workspace wire types', () => {
  it('carries the built-in extensions still to add, with `set` only when it is known', () => {
    const page = { mounts: [], available: [github], count: 0, nextCursor: null };
    expect(Extensions.parse(page)).toEqual(page);
  });

  it('refuses a page without `available`, a variable value, and more than 50 extensions to add', () => {
    expect([
      Extensions.safeParse({ mounts: [], count: 0, nextCursor: null }).success,
      Extensions.safeParse({
        mounts: [],
        available: [{ ...github, variables: [{ name: 'GITHUB_TOKEN', value: 'x' }] }],
        count: 0,
        nextCursor: null,
      }).success,
      Extensions.safeParse({
        mounts: [],
        available: Array.from({ length: 51 }, () => github),
        count: 0,
        nextCursor: null,
      }).success,
    ]).toEqual([false, false, false]);
  });
});
