import {
  loadConfiguration,
  type LoadedExtension,
  type ResolveHostModule,
} from '@edgar/configuration';
import { guardedFetch, workspaceSecrets, type Environment, type ExtensionMount } from '@edgar/core';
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
  const checks = [pass('extensions', detail), ...checkSecrets(mounts, environment)];
  return { checks, extensions, mounts, forges };
}
