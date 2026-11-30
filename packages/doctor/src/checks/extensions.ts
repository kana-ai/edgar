import {
  loadConfiguration,
  type LoadedExtension,
  type ResolveHostModule,
} from '@edgar/configuration';
import {
  guardedFetch,
  workspaceMembership,
  workspaceSecrets,
  type Environment,
  type ExtensionMount,
} from '@edgar/core';
import { failures, pass, skip, type Check } from '../report/check';

/** Loads a workspace's code configuration; replaced in tests. */
export type LoadConfiguration = typeof loadConfiguration;

/** The extension checks, the mounted extensions, and the mounts and the ids of the forge mounts, known only when the configuration loaded. */
export interface ExtensionsCheck {
  readonly checks: readonly Check[];
  readonly extensions: readonly LoadedExtension[];
  readonly mounts?: readonly ExtensionMount[];
  readonly forges?: readonly string[];
}

/**
 * Names the secret store edgard gives every mount, as `workspaceSecrets` picks it; two providers fail, since edgard then refuses to start.
 * @param mounts The mounted extensions.
 * @param environment The workspace's variables.
 * @returns One check, tagged with the provider's mount when there is one.
 */
export function checkSecrets(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'secrets'>[],
  environment: Environment,
): readonly Check[] {
  const picked = workspaceSecrets(mounts, { environment, fetch: guardedFetch([], fetch) });
  if (!picked.ok) return failures('secrets', [picked.error]);
  const { store, mount } = picked.value;
  if (mount === undefined) return [pass('secrets', store.provider)];
  return [{ ...pass('secrets', `${store.provider} from mount ${mount}`), mount }];
}

/**
 * Names the mounts that decide who may become a member, as `workspaceMembership` builds them; a gate that cannot be built fails, since edgard then refuses to start.
 * @param mounts The mounted extensions.
 * @param environment The workspace's variables.
 * @returns One check.
 */
export function checkMembership(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'membership'>[],
  environment: Environment,
): readonly Check[] {
  const built = workspaceMembership(mounts, { environment, fetch: guardedFetch([], fetch) });
  if (!built.ok) return failures('membership', built.error);
  const gates = mounts.flatMap((mount) => (mount.membership === undefined ? [] : [mount.mountId]));
  if (gates.length === 0) return [pass('membership', 'anyone who signs in becomes a member')];
  return [pass('membership', `${gates.join(', ')} decide who becomes a member`)];
}

/**
 * Names each mount with a schedule and its period; a schedule that cannot be built fails, since edgard then refuses to start.
 * @param mounts The mounted extensions.
 * @param environment The workspace's variables.
 * @returns One check per schedule that cannot be built, or one that names them.
 */
export function checkSchedules(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'schedule'>[],
  environment: Environment,
): readonly Check[] {
  const context = { environment, fetch: guardedFetch([], fetch) };
  const built = mounts.flatMap((mount) => {
    const schedule = mount.schedule?.(context);
    return schedule === undefined ? [] : [{ mountId: mount.mountId, schedule }];
  });
  const problems = built.flatMap(({ schedule }) => (schedule.ok ? [] : [schedule.error]));
  if (problems.length > 0) return failures('schedules', problems);
  const named = built.flatMap(({ mountId, schedule }) =>
    schedule.ok ? [`${mountId} every ${schedule.value.everyMinutes} minutes`] : [],
  );
  if (named.length === 0) return [pass('schedules', 'no extension schedules work')];
  return [pass('schedules', named.join(', '))];
}

/**
 * Checks a workspace's `edgar.config.ts` and the extensions it mounts.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @param resolveHost Resolves an `@edgar/*` import to the host's own module.
 * @param load Loads the configuration.
 * @returns The extension checks, the mounted extensions, the mounts and the forge mounts.
 */
export async function checkExtensions(
  root: string,
  environment: Environment,
  resolveHost: ResolveHostModule,
  load: LoadConfiguration = loadConfiguration,
): Promise<ExtensionsCheck> {
  const loaded = await load(root, environment, resolveHost);
  if (!loaded.ok) return { checks: failures('extensions', loaded.error), extensions: [] };
  if (!loaded.value.found) {
    const checks = [skip('extensions', 'no edgar.config.ts, so no extensions')];
    return { checks, extensions: [], mounts: [], forges: [] };
  }
  const list = loaded.value.extensions.map(
    (extension) => `${extension.mountId} ${extension.version}`,
  );
  const detail = list.length === 0 ? 'none mounted' : list.join(', ');
  const forges = loaded.value.mounts.flatMap((mount) =>
    mount.forge === undefined ? [] : [mount.mountId],
  );
  const { extensions, mounts } = loaded.value;
  const checks = [
    pass('extensions', detail),
    ...checkSecrets(mounts, environment),
    ...checkMembership(mounts, environment),
    ...checkSchedules(mounts, environment),
  ];
  return { checks, extensions, mounts, forges };
}
