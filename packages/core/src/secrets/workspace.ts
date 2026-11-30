import { errors } from '../error';
import type { ExtensionMount, MountContext } from '../extension/types';
import { problem, type Problem } from '../result/problem';
import { err, ok, type Result } from '../result/value';
import { environmentSecrets } from './environment';
import type { SecretStore } from './store';

/**
 * Picks the workspace's one secret store: the host environment when no mount provides one, else that mount's store, which itself reads the host environment.
 * @param mounts The mounted extensions.
 * @param context The host context, without a secret store.
 * @returns The store and the mount that provides it, or why the workspace cannot have one store.
 */
export function workspaceSecrets(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'secrets'>[],
  context: MountContext,
): Result<{ readonly store: SecretStore; readonly mount: string | undefined }, Problem> {
  const providers = mounts.flatMap((mount) =>
    mount.secrets === undefined ? [] : [{ mount: mount.mountId, build: mount.secrets }],
  );
  const [provider, ...others] = providers;
  if (others.length > 0) {
    const named = providers.map((found) => found.mount).join(', ');
    return err(problem(errors, 'error_secret_providers_many', { mounts: named }));
  }
  if (provider === undefined) {
    return ok({ store: environmentSecrets(context.environment), mount: undefined });
  }
  const built = provider.build(context);
  return built.ok ? ok({ store: built.value, mount: provider.mount }) : built;
}
