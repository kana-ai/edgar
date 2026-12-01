import { describe, expect, it } from 'bun:test';
import { Extensions, Usage } from '../../src/index';
import { AccountNameInput } from '../../src/wire/workspace';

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
  it('trims a name and keeps it when it has 1 to 120 characters', () => {
    expect([
      AccountNameInput.parse({ name: '  Ada Lovelace ' }),
      AccountNameInput.parse({ name: 'é'.repeat(120) }),
    ]).toEqual([{ name: 'Ada Lovelace' }, { name: 'é'.repeat(120) }]);
  });

  it('refuses a name that is empty once trimmed, too long, or holds a control character', () => {
    expect(
      ['   ', 'a'.repeat(121), 'Ada\nLovelace', 'Ada\u0000', 'Ada\u009b'].map(
        (name) => AccountNameInput.safeParse({ name }).success,
      ),
    ).toEqual([false, false, false, false, false]);
  });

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

  it('carries the money caps of the UTC day and month, with what each window spent and whether new runs wait', () => {
    const page = {
      rows: [],
      count: 0,
      totalCents: 0,
      nextCursor: null,
      limits: {
        daily: { capCents: 2500, spentCents: 2500 },
        monthly: { capCents: null, spentCents: 40_000 },
        held: true,
      },
    };
    expect(Usage.parse(page)).toEqual(page);
  });

  it('refuses money caps with a fraction of a cent, a negative spend or no held flag', () => {
    const page = { rows: [], count: 0, totalCents: 0, nextCursor: null };
    const window = { capCents: null, spentCents: 0 };
    expect([
      Usage.safeParse({
        ...page,
        limits: { daily: { capCents: 1.5, spentCents: 0 }, monthly: window, held: false },
      }).success,
      Usage.safeParse({
        ...page,
        limits: { daily: window, monthly: { capCents: null, spentCents: -1 }, held: false },
      }).success,
      Usage.safeParse({ ...page, limits: { daily: window, monthly: window } }).success,
      Usage.safeParse(page).success,
    ]).toEqual([false, false, false, true]);
  });
});
