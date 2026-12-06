import type { z } from 'zod';
import type { Problem } from '../result/problem';
import type { Result } from '../result/value';
import type { Channel } from '../sources/chat';
import type { EvidenceProvider } from '../sources/evidence';
import type { LogSource } from '../logs/entry';
import type { MembershipGate } from '../membership/gate';
import type { Feeder } from '../sources/feeder';
import type { Forge } from '../sources/forge';
import type { Notifier } from '../sources/notifier';
import type { Releases } from '../sources/releases';
import type { Schedule } from '../sources/schedule';
import type { SecretStore } from '../secrets/store';
import type { SlotEnvironment } from '../sources/environment';
import type { Tracker } from '../sources/tracker';
import type {
  ExtensionRoute,
  MountedRoute,
  MountedTool,
  ScreenDefinition,
  SkillEntry,
  ToolDefinition,
} from './capabilities';
import type { ExtensionState, Logger } from './context';

/** Environment variables by name; an unset variable is undefined. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** A mount's map from an extension's variable name to the name the host reads it under; a mount without one reads each variable under its own name. */
export type VariableMap = Readonly<Record<string, string>>;

/** The second argument of an extension factory: the mount's id, and the names its variables are read under, such as `{ id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } }`. */
export interface MountArgument<Variables extends z.ZodObject = z.ZodObject> {
  readonly id?: string;
  readonly environment?: { readonly [Name in keyof z.input<Variables>]?: string };
}

/** What an extension package declares; its options and variables are parsed when the configuration loads. */
export interface ExtensionDefinition<
  Name extends string = string,
  Options extends z.ZodType = z.ZodType,
  Variables extends z.ZodObject = z.ZodObject,
> {
  readonly name: Name;
  /** What people call the extension, such as "Cloud Logging", shown where a run names what started it; screens fall back on `name` when it is left out. */
  readonly title?: string;
  readonly version: string;
  readonly options: Options;
  readonly environment: Variables;
  /** What a project may set for the mount under `[extensions.<mount>]` of its edgar.toml; nothing when left out. */
  readonly project?: z.ZodType;
  /** The exact https hostnames its capabilities may fetch; an authentication declaring none keeps the host's fetcher. */
  readonly hosts?: readonly string[];
  /** The hostnames the links to its own cards and items are on, such as a tracker's web address; text Edgar posts on any other mount's forge drops a link to one of them. */
  readonly links?: readonly string[];
}

/** Who sent a request, as an authentication capability proved it. */
export interface VerifiedIdentity {
  readonly subject: string;
  readonly email: string;
  /** True when the proof only lets the member read, such as a read-only access token: every role they hold is capped at Viewer. */
  readonly readOnly?: boolean;
  /** True when a personal access token proved it: a tool holding the token may act, but never answer or approve as the person. */
  readonly viaToken?: boolean;
}

/** Proves who sent a request from its headers, or refuses it. */
export type Authentication = (headers: Headers) => Promise<Result<VerifiedIdentity, Problem>>;

/** Fetches one URL; the host passes its own guarded fetcher. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** What an open websocket tells its owner: each text message, and that it closed. */
export interface SocketHandlers {
  readonly message: (data: string) => void;
  readonly close: () => void;
}

/** An open websocket: send text on it, or close it. */
export interface Socket {
  readonly send: (data: string) => void;
  readonly close: () => void;
}

/** Opens a websocket; the host passes its own. */
export type SocketOpener = (url: string, handlers: SocketHandlers) => Socket;

/** Opens a websocket to one of the extension's declared hosts, or says why it may not. */
export type Connector = (url: string, handlers: SocketHandlers) => Result<Socket, Problem>;

/** A repository one of the workspace's projects works on: the project, the repository as owner/name, and the forge mount the project file names for it, undefined when it names none. */
export interface ProjectRepository {
  readonly project: string;
  readonly repository: string;
  readonly forge: string | undefined;
}

/** What a capability is built from: the mount, its checked options and variables, and the ports the host gives it. */
export interface CapabilityContext<Options, Variables> {
  readonly mountId: string;
  readonly options: Options;
  readonly environment: Variables;
  readonly fetch: Fetcher;
  readonly connect: Connector;
  readonly state: ExtensionState;
  readonly log: Logger;
  readonly failures: LogSource;
  readonly secrets: SecretStore;
  /** The repositories the workspace's projects work on, empty when the host names none. */
  readonly projects: readonly ProjectRepository[];
}

/** A runtime adapter, opaque to core: `@edgar/runtime`'s definer makes it, and edgard reads it back typed through that definer, so core never validates or casts it. */
export type RuntimeSlot = object;

/** What an extension may provide beyond its options and variables; `runtime` and `workflows` come with their own port types. */
export interface ExtensionCapabilities<
  Options extends z.ZodType = z.ZodType,
  Variables extends z.ZodObject = z.ZodObject,
> {
  readonly authentication?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Authentication;
  readonly feeder?: (context: CapabilityContext<z.output<Options>, z.output<Variables>>) => Feeder;
  readonly tracker?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Tracker;
  readonly forge?: (context: CapabilityContext<z.output<Options>, z.output<Variables>>) => Forge;
  readonly notifier?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Notifier;
  /** Builds the chat channel the mount listens on, or nothing when its settings leave listening off, such as a missing token. */
  readonly channel?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Channel | undefined;
  readonly logs?: (context: CapabilityContext<z.output<Options>, z.output<Variables>>) => LogSource;
  readonly releases?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Releases;
  readonly evidence?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => EvidenceProvider;
  readonly slotEnvironment?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => SlotEnvironment;
  readonly secrets?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => SecretStore;
  readonly membership?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => MembershipGate;
  readonly schedule?: (
    context: CapabilityContext<z.output<Options>, z.output<Variables>>,
  ) => Schedule;
  readonly tools?: readonly ToolDefinition<
    CapabilityContext<z.output<Options>, z.output<Variables>>
  >[];
  readonly skills?: readonly SkillEntry[];
  readonly screens?: readonly ScreenDefinition[];
  readonly runtime?: RuntimeSlot;
  readonly routes?: readonly ExtensionRoute<
    CapabilityContext<z.output<Options>, z.output<Variables>>
  >[];
}

/** What the host hands a mount to build its capabilities; pass the same object each time, since a capability is built once per context. */
export interface MountContext {
  readonly environment: Environment;
  readonly fetch: Fetcher;
  readonly socket?: SocketOpener;
  readonly state?: (mountId: string) => ExtensionState;
  readonly log?: Logger;
  /** Edgar's own failed runs as log lines; the host gives them only to an edgar-self mount, undefined to any other, and leaves out the runs that mount's feeds started. */
  readonly failures?: (mountId: string) => LogSource | undefined;
  /** The workspace's one secret store; a mount reads the host environment when there is none. */
  readonly secrets?: SecretStore;
  /** The repositories the workspace's projects work on; none when left out. */
  readonly projects?: readonly ProjectRepository[];
}

/** A capability of a mount, built from the host's context, or absent when the extension declares none. */
export type MountCapability<Capability> =
  | ((context: MountContext) => Result<Capability, Problem>)
  | undefined;

/** One entry of `extensions: [...]`; only the factory made by `defineExtension` creates one. */
export interface ExtensionMount<Name extends string = string> {
  readonly mountId: string;
  readonly options: unknown;
  readonly environment?: VariableMap;
  readonly definition: ExtensionDefinition<Name>;
  readonly authentication: MountCapability<Authentication>;
  readonly feeder: MountCapability<Feeder>;
  readonly tracker: MountCapability<Tracker>;
  readonly forge: MountCapability<Forge>;
  readonly notifier: MountCapability<Notifier>;
  readonly channel: MountCapability<Channel | undefined>;
  readonly logs: MountCapability<LogSource>;
  readonly releases: MountCapability<Releases>;
  readonly evidence: MountCapability<EvidenceProvider>;
  readonly slotEnvironment: MountCapability<SlotEnvironment>;
  readonly secrets: MountCapability<SecretStore>;
  readonly membership: MountCapability<MembershipGate>;
  readonly schedule: MountCapability<Schedule>;
  readonly tools: MountCapability<readonly MountedTool[]>;
  readonly routes: MountCapability<readonly MountedRoute[]>;
  readonly skills: readonly SkillEntry[] | undefined;
  readonly screens: readonly ScreenDefinition[] | undefined;
  readonly runtime: RuntimeSlot | undefined;
}

/** A workspace's code configuration, made by `defineConfig`. */
export interface EdgarConfiguration {
  readonly extensions: readonly ExtensionMount[];
}

/** The function an extension package exports, such as `linear({ teams: ['ENG'] })`. */
export type ExtensionFactory<
  Name extends string,
  Options extends z.ZodType,
  Variables extends z.ZodObject = z.ZodObject,
> = ((
  ...parameters: undefined extends z.input<Options>
    ? [options?: z.input<Options>, mount?: MountArgument<Variables>]
    : [options: z.input<Options>, mount?: MountArgument<Variables>]
) => ExtensionMount<Name>) & { readonly definition: ExtensionDefinition<Name> };
