import {
  capabilityProblems,
  guardedFetch,
  isExtensionMount,
  mountVariables,
  problem,
  variableMapReasons,
  type Environment,
  type ExtensionMount,
  type Problem,
  type Problems,
} from '@edgar/core';
import { errors } from '../error';
import { issuesToProblems } from '../schema/issues';
import { MountId } from '../schema/names';

const reserved: ReadonlySet<string> = new Set(['edgar', 'core', 'system', 'local', 'x']);

/** A mounted extension after its checks: what it is, its options as given, and which variables it reads, never their values. */
export interface LoadedExtension {
  readonly mountId: string;
  readonly name: string;
  readonly version: string;
  readonly options: unknown;
  readonly variables: readonly string[];
}

/** The mounts that passed, and every problem found across all of them. */
export interface CheckedMounts {
  readonly extensions: readonly LoadedExtension[];
  readonly mounts: readonly ExtensionMount[];
  readonly problems: Problems;
}

/**
 * Lists the names a mount's variables are read under, after its map.
 * @param mount The mount.
 * @returns One name per variable its extension declares.
 */
function variableNames(mount: ExtensionMount): string[] {
  return Object.keys(mount.definition.environment.shape).map(
    (name) => mount.environment?.[name] ?? name,
  );
}

/**
 * Checks a mount's environment variables against its schema, each under the name its map gives it, never echoing a value.
 * @param mount The mount.
 * @param environment The workspace's variables.
 * @returns One problem per bad map entry, or per missing, malformed or incomplete variable.
 */
function checkVariables(mount: ExtensionMount, environment: Environment): Problem[] {
  const map = mount.environment ?? {};
  const reasons = variableMapReasons(mount.definition, map);
  if (reasons.length > 0) {
    return reasons.map((reason) =>
      problem(errors, 'error_variable_map_invalid', { mount: mount.mountId, reason }),
    );
  }
  const picked = mountVariables(mount.definition, map, environment);
  const parsed = mount.definition.environment.safeParse(picked);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => {
    const name = issue.path[0];
    if (typeof name !== 'string') {
      return problem(errors, 'error_variables_incomplete', {
        mount: mount.mountId,
        reason: issue.message,
      });
    }
    const variable = map[name] ?? name;
    return picked[name] === undefined
      ? problem(errors, 'error_variable_missing', { variable, mount: mount.mountId })
      : problem(errors, 'error_variable_invalid', {
          variable,
          mount: mount.mountId,
          reason: issue.message,
        });
  });
}

/**
 * Checks one mount's id, options and environment variables, then builds its capabilities, refusing all I/O, to check their ports.
 * @param mount The mount.
 * @param index Its place in `extensions`.
 * @param taken The mount ids seen before it.
 * @param environment The workspace's variables.
 * @returns Every problem with this mount.
 */
function checkMount(
  mount: ExtensionMount,
  index: number,
  taken: ReadonlySet<string>,
  environment: Environment,
): Problem[] {
  const where = `edgar.config.ts: extensions[${index}] (${mount.mountId})`;
  const problems: Problem[] = [];
  if (!MountId.safeParse(mount.mountId).success) {
    problems.push(problem(errors, 'error_mount_id_invalid', { where }));
  }
  if (reserved.has(mount.mountId))
    problems.push(problem(errors, 'error_mount_reserved', { where }));
  if (taken.has(mount.mountId)) {
    problems.push(problem(errors, 'error_mount_duplicate', { where, name: mount.definition.name }));
  }
  const options = mount.definition.options.safeParse(mount.options);
  if (!options.success) problems.push(...issuesToProblems(where, options.error));
  const building = { environment, fetch: guardedFetch([], fetch) };
  return [
    ...problems,
    ...checkVariables(mount, environment),
    ...capabilityProblems(mount, building),
  ];
}

/**
 * Checks every mount of a configuration and collects all problems at once.
 * @param mounts The `extensions` array, as exported.
 * @param environment The workspace's variables.
 * @returns The checked mounts, as summaries and as the mount objects edgard builds capabilities from, and every problem.
 */
export function checkMounts(mounts: readonly unknown[], environment: Environment): CheckedMounts {
  const extensions: LoadedExtension[] = [];
  const passed: ExtensionMount[] = [];
  const problems: Problem[] = [];
  const taken = new Set<string>();
  mounts.forEach((mount, index) => {
    if (!isExtensionMount(mount)) {
      problems.push(problem(errors, 'error_mount_plain', { index }));
      return;
    }
    problems.push(...checkMount(mount, index, taken, environment));
    taken.add(mount.mountId);
    extensions.push({
      mountId: mount.mountId,
      name: mount.definition.name,
      version: mount.definition.version,
      options: mount.options,
      variables: variableNames(mount),
    });
    passed.push(mount);
  });
  return { extensions, mounts: passed, problems };
}
