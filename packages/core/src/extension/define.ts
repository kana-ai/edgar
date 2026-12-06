import type { z } from 'zod';
import { errors } from '../error';
import { problem, type Problem } from '../result/problem';
import { fromThrowing } from '../result/capture';
import { err, ok, type Result } from '../result/value';
import { mountRoute, mountTool, reasonOf } from './capabilities';
import { checkDefinition } from './checks';
import { missingFailures, missingState, silentLogger } from './context';
import { guardedFetch, guardedSocket } from './guard';
import { environmentSecrets } from '../secrets/environment';
import type {
  CapabilityContext,
  EdgarConfiguration,
  Environment,
  ExtensionCapabilities,
  ExtensionDefinition,
  ExtensionFactory,
  ExtensionMount,
  Fetcher,
  MountArgument,
  MountCapability,
  MountContext,
  VariableMap,
} from './types';

const mounts = new WeakSet<object>();
const configurations = new WeakSet<object>();

const variableName = /^[A-Z][A-Z0-9_]*$/;

/** Where a capability is mounted: its id, its options as given, its variable map and the hosts it may reach. */
interface Placement {
  readonly mountId: string;
  readonly options: unknown;
  readonly environment: VariableMap;
  readonly hosts: readonly string[];
}

/**
 * Describes why a mount cannot start.
 * @param mountId The mount.
 * @param reason What is wrong, naming paths, never values.
 * @returns The problem.
 */
function setupProblem(mountId: string, reason: string): Problem {
  return problem(errors, 'error_extension_setup_invalid', { mount: mountId, reason });
}

/**
 * Describes why a mount's variables do not parse, naming each variable as the host reads it.
 * @param error The schema error.
 * @param map The mount's variable map.
 * @returns The reason, naming paths, never values.
 */
function variablesReason(error: z.ZodError, map: VariableMap): string {
  return error.issues
    .map((issue) => {
      const [first, ...rest] = issue.path;
      const named = typeof first === 'string' ? (map[first] ?? first) : first;
      const path = named === undefined ? [] : [named, ...rest];
      return `${path.map(String).join('.') || '(value)'}: ${issue.message}`;
    })
    .join('; ');
}

/**
 * Names each entry of a mount's variable map that its extension does not declare, or whose new name is not upper snake case.
 * @param definition The extension's definition.
 * @param map The mount's variable map.
 * @returns One reason per bad entry, empty when the map is good.
 */
export function variableMapReasons(definition: ExtensionDefinition, map: VariableMap): string[] {
  return Object.entries(map).flatMap(([name, renamed]) => {
    if (!Object.hasOwn(definition.environment.shape, name)) {
      return [`${name} is not a variable of ${definition.name}`];
    }
    return variableName.test(renamed)
      ? []
      : [`${name} maps to a name that is not upper snake case`];
  });
}

/**
 * Picks an extension's variables from the host's environment, each under the name the mount's map gives it; an empty value counts as absent, so a blank line in an environment file reads as unset.
 * @param definition The extension's definition.
 * @param map The mount's variable map.
 * @param environment The host's variables.
 * @returns The values, keyed by the extension's own variable names, undefined for an unset or empty one.
 */
export function mountVariables(
  definition: ExtensionDefinition,
  map: VariableMap,
  environment: Environment,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.keys(definition.environment.shape).map((name) => {
      const value = environment[map[name] ?? name];
      return [name, value === '' ? undefined : value];
    }),
  );
}

/**
 * Parses a mount's options and variables for a capability.
 * @param definition The extension's definition.
 * @param placement The mount.
 * @param environment The host's variables.
 * @returns The parsed options and variables, or why the mount cannot start.
 */
function parseSetup<Options extends z.ZodType, Variables extends z.ZodObject>(
  definition: ExtensionDefinition<string, Options, Variables>,
  placement: Placement,
  environment: Environment,
): Result<{ options: z.output<Options>; environment: z.output<Variables> }, Problem> {
  const reasons = variableMapReasons(definition, placement.environment);
  if (reasons.length > 0) return err(setupProblem(placement.mountId, reasons.join('; ')));
  const options = definition.options.safeParse(placement.options);
  if (!options.success) return err(setupProblem(placement.mountId, reasonOf(options.error)));
  const picked = mountVariables(definition, placement.environment, environment);
  const variables = definition.environment.safeParse(picked);
  if (!variables.success) {
    return err(
      setupProblem(placement.mountId, variablesReason(variables.error, placement.environment)),
    );
  }
  return ok({ options: options.data, environment: variables.data });
}

/**
 * Wraps a capability builder so a mount parses its options and variables safely and builds it once per host context.
 * @param definition The extension's definition.
 * @param placement The mount: its id for messages, its options as given and its variable map.
 * @param slot The capability's slot, for messages.
 * @param build The extension's capability builder; a builder that throws is reported as a broken capability.
 * @param narrow Turns the host's fetcher into the one the capability gets.
 * @returns The mount's capability: built once per context, or why it cannot be built.
 */
function capability<Options extends z.ZodType, Variables extends z.ZodObject, Capability>(
  definition: ExtensionDefinition<string, Options, Variables>,
  placement: Placement,
  slot: string,
  build: (context: CapabilityContext<z.output<Options>, z.output<Variables>>) => Capability,
  narrow: (fetch: Fetcher) => Fetcher,
): (context: MountContext) => Result<Capability, Problem> {
  const built = new WeakMap<MountContext, Result<Capability, Problem>>();
  return (context) => {
    const known = built.get(context);
    if (known !== undefined) return known;
    const { mountId } = placement;
    const setup = parseSetup(definition, placement, context.environment);
    const result = !setup.ok
      ? setup
      : fromThrowing(
          () =>
            build({
              mountId,
              options: setup.value.options,
              environment: setup.value.environment,
              fetch: narrow(context.fetch),
              connect: guardedSocket(mountId, placement.hosts, context.socket),
              state: context.state?.(mountId) ?? missingState(mountId),
              log: context.log ?? silentLogger,
              failures: context.failures?.(mountId) ?? missingFailures(mountId),
              secrets: context.secrets ?? environmentSecrets(context.environment),
              projects: context.projects ?? [],
            }),
          () =>
            problem(errors, 'error_capability_invalid', {
              mount: mountId,
              slot,
              reason: 'its builder threw',
            }),
        );
    built.set(context, result);
    return result;
  };
}

/**
 * Copies a declared list and freezes the copy, so the caller cannot change it after the checks.
 * @param list The list as declared.
 * @returns The frozen copy, or undefined when nothing was declared.
 */
function frozenCopy<Item>(list: readonly Item[] | undefined): readonly Item[] | undefined {
  return list && Object.freeze([...list]);
}

/** A capability builder as an extension declares it, or undefined when it declares none. */
type Builder<Options extends z.ZodType, Variables extends z.ZodObject, Capability> =
  | ((context: CapabilityContext<z.output<Options>, z.output<Variables>>) => Capability)
  | undefined;

/**
 * Makes the function that wraps each capability builder of one mount.
 * @param definition The extension's definition.
 * @param placement The mount.
 * @param guard Turns the host's fetcher into the one a capability gets by default.
 * @returns The slot maker: a builder and an optional fetcher narrowing in, the mount's capability out.
 */
function slotMaker<Options extends z.ZodType, Variables extends z.ZodObject>(
  definition: ExtensionDefinition<string, Options, Variables>,
  placement: Placement,
  guard: (fetch: Fetcher) => Fetcher,
) {
  return <Capability>(
    name: string,
    build: Builder<Options, Variables, Capability>,
    narrow = guard,
  ): MountCapability<Capability> => build && capability(definition, placement, name, build, narrow);
}

/**
 * Wraps each port builder a definition declares, for one mount.
 * @param definition The definition as written.
 * @param slot The mount's slot maker.
 * @param signIn The fetcher narrowing for authentication: the host guard when hosts are declared, else the host's own fetcher.
 * @returns One mount capability per port, undefined where the definition declares none.
 */
function portsOf<Options extends z.ZodType, Variables extends z.ZodObject>(
  definition: ExtensionCapabilities<Options, Variables>,
  slot: ReturnType<typeof slotMaker<Options, Variables>>,
  signIn: (fetch: Fetcher) => Fetcher,
) {
  return {
    authentication: slot('authentication', definition.authentication, signIn),
    feeder: slot('feeder', definition.feeder),
    tracker: slot('tracker', definition.tracker),
    forge: slot('forge', definition.forge),
    notifier: slot('notifier', definition.notifier),
    channel: slot('channel', definition.channel),
    logs: slot('logs', definition.logs),
    releases: slot('releases', definition.releases),
    evidence: slot('evidence', definition.evidence),
    slotEnvironment: slot('slotEnvironment', definition.slotEnvironment),
    secrets: slot('secrets', definition.secrets),
    membership: slot('membership', definition.membership),
    schedule: slot('schedule', definition.schedule),
  };
}

/**
 * Copies a mount's variable map and freezes the copy, dropping entries left undefined.
 * @param mount The factory's mount argument, if any.
 * @returns The frozen map, empty when none was given.
 */
function variableMapOf(mount: MountArgument | undefined): VariableMap {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(mount?.environment ?? {}).flatMap(([name, renamed]) =>
        renamed === undefined ? [] : [[name, renamed]],
      ),
    ),
  );
}

/**
 * Records a mount as made by `defineExtension`, the brand `isExtensionMount` checks.
 * @param mount The frozen mount.
 * @returns The same mount.
 */
function remembered<Mount extends ExtensionMount>(mount: Mount): Mount {
  mounts.add(mount);
  return mount;
}

/**
 * Copies the declared fields of a definition, its hosts and links frozen, and freezes the copy.
 * @param definition The definition as written.
 * @param allowed The frozen copy of its hosts, when it declares some.
 * @returns The frozen definition a mount carries.
 */
function frozenDefinition<Name extends string>(
  definition: ExtensionDefinition<Name>,
  allowed: readonly string[] | undefined,
): ExtensionDefinition<Name> {
  const links = frozenCopy(definition.links);
  return Object.freeze({
    name: definition.name,
    ...(definition.title === undefined ? {} : { title: definition.title.trim() }),
    version: definition.version,
    options: definition.options,
    environment: definition.environment,
    ...(definition.project === undefined ? {} : { project: definition.project }),
    ...(allowed === undefined ? {} : { hosts: allowed }),
    ...(links === undefined ? {} : { links }),
  });
}

/**
 * Defines an extension and returns the factory a workspace mounts it with; membership in a private set is the brand.
 * @param definition The extension's name, version, options schema, environment schema and capabilities.
 * @returns A factory whose mounts are frozen and branded.
 */
export function defineExtension<
  const Name extends string,
  Options extends z.ZodType,
  Variables extends z.ZodObject,
>(
  definition: ExtensionDefinition<Name, Options, Variables> &
    ExtensionCapabilities<Options, Variables>,
): ExtensionFactory<Name, Options, Variables> {
  checkDefinition(definition);
  const allowed = frozenCopy(definition.hosts);
  const [toolList, routeList] = [frozenCopy(definition.tools), frozenCopy(definition.routes)];
  const [skillList, screenList] = [frozenCopy(definition.skills), frozenCopy(definition.screens)];
  const frozen = frozenDefinition(definition, allowed);
  const guard = (fetch: Fetcher): Fetcher => guardedFetch(allowed ?? [], fetch);
  const factory = (options?: unknown, mount?: MountArgument): ExtensionMount<Name> => {
    const mountId = mount?.id ?? frozen.name;
    const environment = variableMapOf(mount);
    const placement = { mountId, options, environment, hosts: allowed ?? [] };
    const slot = slotMaker(definition, placement, guard);
    const created: ExtensionMount<Name> = Object.freeze({
      mountId,
      options,
      environment,
      definition: frozen,
      ...portsOf(definition, slot, allowed ? guard : (fetch) => fetch),
      tools: slot(
        'tools',
        toolList && ((context) => toolList.map((tool) => mountTool(mountId, tool, context))),
      ),
      routes: slot(
        'routes',
        routeList && ((context) => routeList.map((route) => mountRoute(mountId, route, context))),
      ),
      skills: skillList,
      screens: screenList,
      runtime: definition.runtime,
    });
    return remembered(created);
  };
  return Object.assign(factory, { definition: frozen });
}

type NoExtraKeys<T, Shape> = { readonly [K in Exclude<keyof T, keyof Shape>]: never };

/**
 * Defines a workspace's code configuration; an unknown key is a compile error.
 * @param configuration The extensions the workspace mounts.
 * @returns A frozen, branded configuration.
 */
export function defineConfig<const Configuration extends EdgarConfiguration>(
  configuration: Configuration & NoExtraKeys<Configuration, EdgarConfiguration>,
): EdgarConfiguration {
  const created: EdgarConfiguration = Object.freeze({
    extensions: Object.freeze([...configuration.extensions]),
  });
  configurations.add(created);
  return created;
}

/**
 * Tells whether a value is a mount made by an extension factory.
 * @param value Any value.
 * @returns True only for a mount the factory created, never for a copy.
 */
export function isExtensionMount(value: unknown): value is ExtensionMount {
  return typeof value === 'object' && value !== null && mounts.has(value);
}

/**
 * Tells whether a value is a configuration made by `defineConfig`.
 * @param value Any value.
 * @returns True only for a configuration `defineConfig` created.
 */
export function isEdgarConfiguration(value: unknown): value is EdgarConfiguration {
  return typeof value === 'object' && value !== null && configurations.has(value);
}
