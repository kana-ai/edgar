import { ProjectName } from '@edgar/configuration';
import { memberId } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  authorize,
  leastRole,
  localEmail,
  localScope,
  openScope,
  type Action,
} from '../../src/scope/authorize';
import type { Standing } from '../../src/scope/grants';

const member = memberId.parse('0195f0a0-0000-7000-8000-000000000001');
const web = ProjectName.parse('web');
const api = ProjectName.parse('api');

const allowed = {
  none: [],
  viewer: ['read'],
  operator: [
    'read',
    'run.retry',
    'run.return',
    'run.cancel',
    'question.answer',
    'approval.decide',
    'memory.capture',
    'memory.accept',
  ],
  admin: Object.keys(leastRole),
} as const satisfies Record<Standing, readonly string[]>;

const actions = Object.keys(leastRole).filter((action): action is Action => action in leastRole);
const cases = (['none', 'viewer', 'operator', 'admin'] as const).flatMap((role) =>
  actions.map((action) => ({
    role,
    action,
    expected: allowed[role].some((entry) => entry === action),
  })),
);

/**
 * Opens a scope for test roles.
 * @param workspace The workspace role.
 * @param projects The project grants.
 * @returns The scope's result.
 */
function scopeOf(
  workspace: Standing,
  projects: readonly (readonly [ProjectName, Standing])[] = [],
): ReturnType<typeof openScope> {
  return openScope(member, 'one@example.com', { workspace, projects: new Map(projects) });
}

describe('authorize', () => {
  test.each(cases)('$role in a project may $action: $expected', ({ role, action, expected }) => {
    const scope = scopeOf('none', [[web, role]]);
    expect(scope.ok && authorize(scope.value, action, web).ok).toBe(
      expected && action !== 'settings.write',
    );
  });

  test.each(cases.filter((entry) => entry.role !== 'none'))(
    '$role in the workspace may $action: $expected',
    ({ role, action, expected }) => {
      const scope = scopeOf(role);
      expect(scope.ok && authorize(scope.value, action, undefined).ok).toBe(expected);
    },
  );

  test('a project grant overrides the workspace role in that project only', () => {
    const scope = scopeOf('viewer', [[web, 'operator']]);
    expect(
      scope.ok && [
        authorize(scope.value, 'run.retry', web).ok,
        authorize(scope.value, 'run.retry', api).ok,
      ],
    ).toEqual([true, false]);
  });

  test('a none grant removes one project under an admin workspace role', () => {
    const scope = scopeOf('admin', [[web, 'none']]);
    expect(scope.ok && authorize(scope.value, 'read', web)).toMatchObject({
      ok: false,
      error: { code: 'error_access_denied' },
    });
  });

  test('settings are checked against the workspace role, never a project grant', () => {
    const scope = scopeOf('viewer', [[web, 'admin']]);
    expect(scope.ok && authorize(scope.value, 'settings.write', web)).toMatchObject({
      ok: false,
      error: { code: 'error_access_denied' },
    });
  });
});

describe('openScope', () => {
  test.each([
    ['no role anywhere', 'none', []],
    ['only none grants', 'none', [[web, 'none']]],
  ] as const)('refuses someone with %s', (_case, workspace, projects) => {
    expect(scopeOf(workspace, projects)).toMatchObject({
      ok: false,
      error: { code: 'error_access_no_role' },
    });
  });

  test.each(actions.map((action) => ({ action })))(
    'the local principal may $action unless it is a human decision',
    ({ action }) => {
      const human = ['question.answer', 'approval.decide', 'memory.accept'].includes(action);
      const result = authorize(localScope(), action, web);
      expect(result.ok).toBe(!human);
      if (human) expect(result).toMatchObject({ error: { code: 'error_access_local_decision' } });
    },
  );

  test('the local principal shows the reserved address and its own limit key', () => {
    const scope = localScope();
    expect([scope.email, scope.key, scope.principal.kind]).toEqual([localEmail, 'local', 'local']);
    const signed = scopeOf('viewer');
    expect(signed.ok && [signed.value.email, signed.value.key]).toEqual([
      'one@example.com',
      member,
    ]);
  });
});

describe('holdsAtLeast', () => {
  test('finds a role in the workspace or in any one project', () => {
    const scopeOf = (workspace: Standing, project: Standing) =>
      openScope(member, 'one@example.com', { workspace, projects: new Map([[web, project]]) });
    const cases = [
      scopeOf('viewer', 'operator'),
      scopeOf('admin', 'none'),
      scopeOf('viewer', 'viewer'),
    ].map((scope) => scope.ok && scope.value.holdsAtLeast('operator'));
    expect(cases).toEqual([true, true, false]);
  });
});
