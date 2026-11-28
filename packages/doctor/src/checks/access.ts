import type { LoadedExtension, Workspace } from '@edgar/configuration';
import { problem, type Environment } from '@edgar/core';
import { errors } from '../error';
import { failures, pass, warning, type Check } from '../report/check';

const loopback: ReadonlySet<string> = new Set(['localhost', '::1']);

/**
 * Tells whether google-iap options name at least one domain.
 * @param options The mount's options, as given.
 * @returns True when `domains` is a non-empty list.
 */
function namesDomains(options: unknown): boolean {
  return (
    typeof options === 'object' &&
    options !== null &&
    'domains' in options &&
    Array.isArray(options.domains) &&
    options.domains.length > 0
  );
}

/**
 * Checks who google-iap admits: Admin by default only for listed domains, and whether edgard listens beyond loopback.
 * @param workspace The workspace, when it loaded.
 * @param extensions The mounted extensions, when the configuration loaded.
 * @param environment The workspace's variables.
 * @returns No line without google-iap; else a failure, a warning or a pass, naming the google-iap mount.
 */
export function checkAccess(
  workspace: Workspace | undefined,
  extensions: readonly LoadedExtension[],
  environment: Environment,
): readonly Check[] {
  const iap = extensions.find((extension) => extension.name === 'google-iap');
  if (workspace === undefined || iap === undefined) return [];
  return iapLines(workspace, iap, environment).map((check) => ({ ...check, mount: iap.mountId }));
}

/**
 * Checks one google-iap mount against `[access]` and the address edgard listens on.
 * @param workspace The workspace.
 * @param iap The google-iap mount.
 * @param environment The workspace's variables.
 * @returns A failure, a warning or a pass.
 */
function iapLines(
  workspace: Workspace,
  iap: LoadedExtension,
  environment: Environment,
): readonly Check[] {
  const defaultRole = workspace.file.access.default_role;
  if (defaultRole === 'admin' && !namesDomains(iap.options)) {
    return failures('access', [problem(errors, 'error_access_admits_everyone')]);
  }
  const host = environment['EDGAR_HOST'] ?? '127.0.0.1';
  if (!loopback.has(host) && !host.startsWith('127.')) {
    return [warning('access', problem(errors, 'error_access_host_exposed', { host }))];
  }
  return [pass('access', `google-iap verifies every request; default role ${defaultRole}`)];
}
