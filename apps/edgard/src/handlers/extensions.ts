import type { OutputOf } from '@edgar/contracts';
import { ok, type ExtensionMount } from '@edgar/core';
import type { Check } from '@edgar/doctor';
import { builtInExtensions } from '@edgar/extensions';
import type { Handler } from '../http/pipeline';
import { pageInMemory, positionKey } from './cursor';
import type { DoctorRun } from './doctor';

/** What the extensions handler lists: the mounts edgard started with, and the doctor that says how each stands. */
export interface ExtensionsDependencies extends DoctorRun {
  readonly mounts: readonly ExtensionMount[];
}

/** One mount as the extensions route answers it. */
type MountAnswer = OutputOf<'extensions'>['mounts'][number];

/** One built-in extension as the extensions route offers it. */
type AvailableAnswer = OutputOf<'extensions'>['available'][number];

const capabilities = [
  'authentication',
  'feeder',
  'tracker',
  'forge',
  'notifier',
  'channel',
  'logs',
  'releases',
  'evidence',
  'slotEnvironment',
  'secrets',
  'membership',
  'schedule',
  'tools',
  'routes',
  'skills',
  'runtime',
] as const satisfies readonly (keyof ExtensionMount)[];

/**
 * Lists the names a mount's variables are read under, after its map.
 * @param mount The mount.
 * @returns One name per variable its extension declares.
 */
export function variableNames(mount: ExtensionMount): string[] {
  return Object.keys(mount.definition.environment.shape).map(
    (name) => mount.environment?.[name] ?? name,
  );
}

/**
 * Picks the doctor's lines about one mount: those naming it, those about its variables, and a configuration that no longer loads, which names no mount and so stands for each.
 * shortcut: a configuration that fails to load names its mount only in its sentence, so it marks every mount; carry the mount id on configuration problems when one bad mount among many is common.
 * @param mountId The mount id.
 * @param names The names its variables are read under.
 * @param checks The doctor's checks.
 * @returns The lines about the mount.
 */
function linesOf(mountId: string, names: readonly string[], checks: readonly Check[]): Check[] {
  return checks.filter(
    (check) =>
      check.mount === mountId ||
      (check.variable !== undefined && names.includes(check.variable)) ||
      (check.name === 'extensions' && check.mount === undefined && check.status === 'fail'),
  );
}

/**
 * Says how a mount stands from its lines: the first failing one, else the first warning, else a pass.
 * @param lines The doctor's lines about the mount.
 * @returns The status, with the line's sentence and fix when it is not a pass.
 */
function healthOf(lines: readonly Check[]): Pick<MountAnswer, 'status' | 'detail' | 'fix'> {
  const failing = lines.find((check) => check.status === 'fail');
  const worst = failing ?? lines.find((check) => check.status === 'warn');
  if (worst === undefined) return { status: 'pass' };
  return {
    status: failing === undefined ? 'warn' : 'fail',
    detail: worst.detail.slice(0, 2000),
    ...(worst.fix === undefined ? {} : { fix: worst.fix.slice(0, 2000) }),
  };
}

/**
 * Describes one mount: what it is, what it provides, its variables by name and whether the doctor found each set, and how it stands. A variable the doctor did not reach reads as not set; a value is never read.
 * @param mount The mount.
 * @param checks The doctor's checks.
 * @returns The mount as the route answers it.
 */
function mountOf(mount: ExtensionMount, checks: readonly Check[]): MountAnswer {
  const names = variableNames(mount).slice(0, 50);
  return {
    mountId: mount.mountId,
    name: mount.definition.name,
    version: mount.definition.version,
    capabilities: capabilities.filter((name) => mount[name] !== undefined),
    screens: (mount.screens ?? []).map(({ id, label, icon, role }) => ({ id, label, icon, role })),
    variables: names.map((name) => ({
      name,
      set: checks.some((check) => check.variable === name && check.status !== 'skip'),
    })),
    ...healthOf(linesOf(mount.mountId, names, checks)),
  };
}

/**
 * Says whether a variable is set when the doctor checked that name; a name it did not check stays unknown.
 * @param name The variable's name.
 * @param checks The doctor's checks.
 * @returns The variable, with `set` only when it is known.
 */
function variableOf(name: string, checks: readonly Check[]): AvailableAnswer['variables'][number] {
  const lines = checks.filter((check) => check.variable === name);
  return lines.length === 0
    ? { name }
    : { name, set: lines.some((line) => line.status !== 'skip') };
}

/**
 * Lists the built-in extensions no mount uses, matched by extension name, with what an admin needs to mount one: its import, whether its call needs options, its variables and its hosts.
 * @param mounts The mounts edgard started with.
 * @param checks The doctor's checks.
 * @returns The extensions an admin can still add, in the registry's order.
 */
function availableOf(
  mounts: readonly ExtensionMount[],
  checks: readonly Check[],
): AvailableAnswer[] {
  const mounted = new Set(mounts.map((mount) => mount.definition.name));
  return Object.values(builtInExtensions)
    .filter((entry) => !mounted.has(entry.definition.name))
    .map(({ importFrom, exportName, definition }) => ({
      name: definition.name,
      version: definition.version,
      importFrom,
      exportName,
      optionsRequired: !definition.options.safeParse(undefined).success,
      variables: Object.keys(definition.environment.shape)
        .slice(0, 50)
        .map((name) => variableOf(name, checks)),
      hosts: (definition.hosts ?? []).slice(0, 20),
    }));
}

/**
 * Builds the handler that lists one page of the mounted extensions in mount order, which is fixed while edgard runs, running the doctor anew on each call to say how each stands, and the built-in extensions still to add.
 * @param dependencies The mounts and the doctor.
 * @returns The handler.
 */
export function createExtensions(dependencies: ExtensionsDependencies): Handler<'extensions'> {
  const keyed = dependencies.mounts.map((mount, index) => ({ mount, key: positionKey(index) }));
  return async (input) => {
    const page = pageInMemory(keyed, (entry) => entry.key, input);
    const { checks } = await dependencies.runDoctor();
    return ok({
      mounts: page.rows.map((entry) => mountOf(entry.mount, checks)),
      available: availableOf(dependencies.mounts, checks),
      count: page.count,
      nextCursor: page.nextCursor,
    });
  };
}
