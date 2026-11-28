import { WorkspaceFile, type LoadedExtension, type Workspace } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { checkAccess } from '../../src/checks/access';

/**
 * Builds a loaded workspace with an `[access]` default role.
 * @param defaultRole The default role.
 * @returns The workspace.
 */
function workspaceWith(defaultRole: 'admin' | 'viewer'): Workspace {
  const file = WorkspaceFile.parse({
    workspace: { name: 'team' },
    access: { default_role: defaultRole },
  });
  return { root: '/w', file, projects: [] };
}

/**
 * Builds a loaded google-iap mount.
 * @param options Its options, as given.
 * @returns The loaded extension.
 */
function iap(options: unknown): LoadedExtension {
  const variables = ['GOOGLE_IAP_AUDIENCE'];
  return { mountId: 'google-iap', name: 'google-iap', version: '0.1.0', options, variables };
}

const domains = { domains: ['example.com'] };

describe('checkAccess', () => {
  test.each([
    [
      'admin by default with no domains',
      'admin',
      iap(undefined),
      {},
      { status: 'fail', code: 'error_access_admits_everyone' },
    ],
    [
      'admin by default with an empty domain list',
      'admin',
      iap({ domains: [] }),
      {},
      { status: 'fail', code: 'error_access_admits_everyone' },
    ],
    ['admin by default for listed domains', 'admin', iap(domains), {}, { status: 'pass' }],
    ['viewer by default with no domains', 'viewer', iap(undefined), {}, { status: 'pass' }],
    ['a loopback host', 'admin', iap(domains), { EDGAR_HOST: '127.0.0.1' }, { status: 'pass' }],
    [
      'a private address',
      'admin',
      iap(domains),
      { EDGAR_HOST: '10.0.0.5' },
      { status: 'warn', code: 'error_access_host_exposed' },
    ],
  ] as const)('reports %s', (_case, role, extension, environment, expected) => {
    expect(checkAccess(workspaceWith(role), [extension], environment)).toMatchObject([expected]);
  });

  test('names the google-iap mount on its line', () => {
    const mounted = { ...iap(domains), mountId: 'sign-in' };
    expect(checkAccess(workspaceWith('viewer'), [mounted], {})).toEqual([
      {
        name: 'access',
        status: 'pass',
        detail: 'google-iap verifies every request; default role viewer',
        mount: 'sign-in',
      },
    ]);
  });

  test('says nothing when google-iap is not mounted', () => {
    expect(checkAccess(workspaceWith('admin'), [], {})).toEqual([]);
  });
});
