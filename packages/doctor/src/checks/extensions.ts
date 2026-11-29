import {
  loadConfiguration,
  type LoadedExtension,
  type ResolveHostModule,
} from '@edgar/configuration';
import type { Environment } from '@edgar/core';
import { failures, pass, skip, type Check } from '../report/check';

/** Loads a workspace's code configuration; replaced in tests. */
export type LoadConfiguration = typeof loadConfiguration;

/** The extension checks, the mounted extensions, and the ids of the mounts that are forges, known only when the configuration loaded. */
export interface ExtensionsCheck {
  readonly checks: readonly Check[];
  readonly extensions: readonly LoadedExtension[];
  readonly forges?: readonly string[];
}

/**
 * Checks a workspace's `edgar.config.ts` and the extensions it mounts.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @param resolveHost Resolves an `@edgar/*` import to the host's own module.
 * @param load Loads the configuration.
 * @returns The extension checks, the mounted extensions and the forge mounts.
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
    return { checks, extensions: [], forges: [] };
  }
  const list = loaded.value.extensions.map(
    (extension) => `${extension.mountId} ${extension.version}`,
  );
  const detail = list.length === 0 ? 'none mounted' : list.join(', ');
  const forges = loaded.value.mounts.flatMap((mount) =>
    mount.forge === undefined ? [] : [mount.mountId],
  );
  return { checks: [pass('extensions', detail)], extensions: loaded.value.extensions, forges };
}
