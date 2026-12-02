import { AccessSection, ProjectName, WorkspaceFile } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { readOnlyRoles, rolesOf, type Roles } from '../../src/scope/grants';

const web = ProjectName.parse('web');
const api = ProjectName.parse('api');

const access = AccessSection.parse({
  default_role: 'viewer',
  grants: [
    { email: 'lead@example.com', role: 'admin' },
    { email: 'lead@example.com', role: 'viewer', project: 'web' },
    { email: 'guest@example.com', role: 'operator', project: 'api' },
    { email: 'gone@example.com', role: 'none' },
  ],
});

const leftOut = WorkspaceFile.parse({ workspace: { name: 'team' } }).access;

describe('rolesOf', () => {
  test.each([
    ['a workspace grant and a project grant', 'lead@example.com', 'admin', [[web, 'viewer']]],
    ['only a project grant, never the default', 'guest@example.com', 'none', [[api, 'operator']]],
    ['a removal grant', 'gone@example.com', 'none', []],
    ['no grant at all, so the default', 'new@example.com', 'viewer', []],
  ] as const)('reads %s', (_case, email, workspace, projects) => {
    expect(rolesOf(access, email)).toEqual({ workspace, projects: new Map(projects) });
  });

  test.each([
    ['without an [access] section', leftOut, 'none'],
    [
      'with only a project grant under the admin default',
      AccessSection.parse({
        default_role: 'admin',
        grants: [{ email: 'new@example.com', role: 'viewer', project: 'web' }],
      }),
      'none',
    ],
    [
      'with a removal grant under the admin default',
      AccessSection.parse({
        default_role: 'admin',
        grants: [{ email: 'new@example.com', role: 'none' }],
      }),
      'none',
    ],
  ] as const)('reads the workspace role %s', (_case, section, workspace) => {
    expect(rolesOf(section, 'new@example.com').workspace).toBe(workspace);
  });
});

describe('readOnlyRoles', () => {
  test('caps every role at viewer and never gives a role where there was none', () => {
    const roles: Roles = {
      workspace: 'admin',
      projects: new Map([
        [web, 'operator'],
        [api, 'none'],
      ]),
    };
    expect(readOnlyRoles(roles)).toEqual({
      workspace: 'viewer',
      projects: new Map([
        [web, 'viewer'],
        [api, 'none'],
      ]),
    });
    expect(readOnlyRoles({ workspace: 'none', projects: new Map() }).workspace).toBe('none');
  });
});
