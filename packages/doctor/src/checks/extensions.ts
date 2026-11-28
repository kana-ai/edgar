import {
  loadConfiguration,
  type LoadedExtension,
  type ResolveHostModule,
} from '@edgar/configuration';
import type { Environment } from '@edgar/core';
import { failures, pass, skip, type Check } from '../report/check';

/** Loads a workspace's code configuration; replaced in tests. */
export type LoadConfiguration = typeof loadConfiguration;

/** The extension checks, and the mounted extensions when the configuration loaded. */
export interface ExtensionsCheck {
  readonly checks: readonly Check[];
  readonly extensions: readonly LoadedExtension[];
}

/**
 * Checks a workspace's `edgar.config.ts` and the extensions it mounts.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @param resolveHost Resolves an `@edgar/*` import to the host's own module.
 * @param load Loads the configuration.
 * @returns The extension checks and the mounted extensions.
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
    return { checks: [skip('extensions', 'no edgar.config.ts, so no extensions')], extensions: [] };
  }
  const list = loaded.value.extensions.map(
    (extension) => `${extension.mountId} ${extension.version}`,
  );
  const detail = list.length === 0 ? 'none mounted' : list.join(', ');
  return { checks: [pass('extensions', detail)], extensions: loaded.value.extensions };
}
