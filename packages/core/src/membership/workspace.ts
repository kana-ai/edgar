import type { ExtensionMount, MountContext } from '../extension/types';
import type { Problem, Problems } from '../result/problem';
import { err, ok, type Result } from '../result/value';
import type { MembershipGate } from './gate';

/**
 * Builds the workspace's one membership gate from every mount that provides one: an identity becomes a member only when each of them admits it, asked in mount order.
 * @param mounts The mounted extensions.
 * @param context The host context they are built with.
 * @returns The gate, undefined when no mount provides one, or every gate that failed to build.
 */
export function workspaceMembership(
  mounts: readonly Pick<ExtensionMount, 'membership'>[],
  context: MountContext,
): Result<MembershipGate | undefined, Problems> {
  const built = mounts.flatMap((mount) => mount.membership?.(context) ?? []);
  const problems: Problem[] = built.flatMap((result) => (result.ok ? [] : [result.error]));
  if (problems.length > 0) return err(problems);
  const gates = built.flatMap((result) => (result.ok ? [result.value] : []));
  if (gates.length === 0) return ok(undefined);
  return ok({
    admit: async (identity, intent) => {
      for (const gate of gates) {
        const admitted = await gate.admit(identity, intent);
        if (!admitted.ok) return admitted;
      }
      return ok(undefined);
    },
  });
}
