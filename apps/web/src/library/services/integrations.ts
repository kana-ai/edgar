import type { Client, Outcome, OutputOf, Refusal } from '@edgar/contracts';
import type {
  AddCheck,
  AddChoice,
  DoctorCheck,
  ExtensionDetail,
  ExtensionKind,
  ExtensionLogo,
  Health,
  IntegrationsData,
  PanelAction,
  Remote,
  RowEnd,
} from '@edgar/ui/screens';
import { everyPage } from '#web/library/api/pages';
import { importLineOf, mountChange } from '#web/library/rules/mount';
import { refusalStateOf, remoteOf } from '#web/library/rules/outcome';

/** Integrations for anyone signed in, or the refusal that denies the page. */
export type IntegrationsLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | {
      readonly kind: 'loaded';
      readonly integrations: Remote<IntegrationsData, 'unavailable'>;
      /** The built-in extensions still to add, each with its change to edgar.config.ts. */
      readonly choices: readonly AddChoice[];
    };

type Mount = OutputOf<'extensions'>['mounts'][number];

type Available = OutputOf<'extensions'>['available'][number];

const kinds = [
  ['tracker', 'tracker'],
  ['forge', 'repository'],
  ['runtime', 'modelKey'],
  ['feeder', 'feeder'],
  ['logs', 'feeder'],
  ['authentication', 'signIn'],
  ['channel', 'channel'],
  ['notifier', 'channel'],
] as const satisfies readonly (readonly [string, ExtensionKind])[];

const logos = [
  [/linear/, 'linear'],
  [/github/, 'github'],
  [/claude|anthropic/, 'claude'],
  [/codex|openai/, 'openai'],
  [/slack/, 'slack'],
  [/mail/, 'mail'],
  [/sentry/, 'bug'],
] as const satisfies readonly (readonly [RegExp, ExtensionLogo])[];

const healths = {
  pass: { kind: 'healthy' },
  warn: { kind: 'problem', tone: 'wait', label: 'Needs a look', icon: 'alert', attention: false },
  fail: { kind: 'problem', tone: 'bad', label: 'Check failed', icon: 'alert', attention: true },
} as const satisfies Record<Mount['status'], Health>;

const copyPrefix = 'copy ';
/** The start of the panel action that opens a feeder's page, before its mount id. */
const feederPrefix = 'feeder ';
/** The panel line that names a mount's extension, which Check looks a new mount up by. */
const packageLabel = 'Package';

/**
 * Finds the command a fix marks in backticks, the only way the doctor names one.
 * @param fix The fix, when there is one.
 * @returns The command, or undefined when the fix names none.
 */
export function commandOf(fix: string | undefined): string | undefined {
  return fix === undefined ? undefined : /`([^`]+)`/.exec(fix)?.[1];
}

/**
 * Groups a mount by the first thing it provides that the screen has a group for; the rest, such as a secret store, sit under Other.
 * @param mount The mount.
 * @returns Its group.
 */
function kindOf(mount: Mount): ExtensionKind {
  return kinds.find(([capability]) => mount.capabilities.includes(capability))?.[1] ?? 'other';
}

/**
 * Offers a failing mount's fix command to copy, since the command runs on the server; nothing when the doctor names no command.
 * @param mount The mount.
 * @returns The row's end.
 */
function endOf(mount: Mount): RowEnd {
  const command = commandOf(mount.fix);
  if (mount.status !== 'fail' || command === undefined) return { kind: 'none' };
  return { kind: 'fix', id: `${copyPrefix}${command}`, label: 'Copy the fix', primary: false };
}

/**
 * Reads the command out of an action this service made, when it is one.
 * @param action The row or panel action.
 * @returns The command to copy, or undefined for any other action.
 */
export function copiedCommand(action: string): string | undefined {
  return action.startsWith(copyPrefix) ? action.slice(copyPrefix.length) : undefined;
}

/**
 * Reads the mount id out of an Open feeder action this service made, when it is one.
 * @param action The row or panel action.
 * @returns The mount id, or undefined for any other action.
 */
export function openedFeeder(action: string): string | undefined {
  return action.startsWith(feederPrefix) ? action.slice(feederPrefix.length) : undefined;
}

/**
 * Builds the checks of one mount: its failing or warning line with the fix, then each variable it reads, set or not.
 * @param mount The mount.
 * @returns The checks.
 */
function checksOf(mount: Mount): DoctorCheck[] {
  const health: DoctorCheck[] =
    mount.status === 'pass' || mount.detail === undefined
      ? []
      : [
          {
            name: mount.detail,
            state: mount.status === 'fail' ? 'bad' : 'wait',
            ...(mount.fix === undefined ? {} : { output: { error: mount.fix } }),
          },
        ];
  return [
    ...health,
    ...mount.variables.map((variable): DoctorCheck => ({
      name: `${variable.name} is ${variable.set ? 'set' : 'not set'}`,
      state: variable.set ? 'ok' : 'skip',
    })),
  ];
}

/**
 * Builds the panel behind a mount from that mount alone: its facts, health, fix and variables.
 * @param mount The mount.
 * @returns The detail.
 */
function detailOf(mount: Mount): ExtensionDetail {
  const command = commandOf(mount.fix);
  const fix: PanelAction[] =
    command === undefined || mount.status !== 'fail'
      ? []
      : [{ id: `${copyPrefix}${command}`, label: `Copy ${command}`, primary: true }];
  const actions: PanelAction[] = mount.capabilities.some(
    (capability) => capability === 'feeder' || capability === 'logs',
  )
    ? [
        ...fix,
        {
          id: `${feederPrefix}${mount.mountId}`,
          label: 'Open feeder',
          primary: fix.length === 0,
        },
      ]
    : fix;
  const screens = mount.screens.map((screen) => screen.label).join(', ');
  return {
    health: healths[mount.status],
    properties: [
      { label: packageLabel, value: mount.name },
      { label: 'Version', value: mount.version, mono: true },
      { label: 'Mount id', value: mount.mountId, mono: true },
      { label: 'Provides', value: mount.capabilities.join(', ') || 'Nothing listed' },
      ...(screens === '' ? [] : [{ label: 'Screens', value: screens }]),
    ],
    command: 'edgar doctor',
    checks: checksOf(mount),
    notes: mount.status === 'pass' || mount.fix === undefined ? [] : [`What to do: ${mount.fix}`],
    aside: 'Variables appear by name only. Their values never leave the server.',
    ...(actions.length === 0 ? {} : { actions }),
  };
}

/**
 * Maps the mounted extensions, each with its own health and variables, onto the Integrations screen.
 * @param extensions The extensions route's answer.
 * @returns What the Integrations screen shows.
 */
export function integrationsOf(
  extensions: Pick<OutputOf<'extensions'>, 'mounts'>,
): IntegrationsData {
  return {
    extensions: extensions.mounts.map((mount) => ({
      id: mount.mountId,
      name: mount.mountId === mount.name ? mount.name : `${mount.name} · ${mount.mountId}`,
      sub: mount.capabilities.join(', ') || 'nothing listed',
      logo: logos.find(([pattern]) => pattern.test(mount.name))?.[1] ?? 'inbox',
      kind: kindOf(mount),
      health: healths[mount.status],
      lastSignal: `Version ${mount.version}`,
      end: endOf(mount),
    })),
    details: Object.fromEntries(extensions.mounts.map((mount) => [mount.mountId, detailOf(mount)])),
  };
}

/**
 * Turns the built-in extensions still to add into the Add an extension choices, each with its change against edgar.config.ts when the file is known.
 * @param available The extensions route's built-ins no mount uses.
 * @param file The text of edgar.config.ts, or undefined when the page cannot read it.
 * @returns One choice per extension, in the route's order.
 */
export function choicesOf(available: readonly Available[], file: string | undefined): AddChoice[] {
  return available.map((extension) => {
    const mount = { ...extension, call: `${extension.exportName}()` };
    const diff = file === undefined ? undefined : mountChange(file, mount);
    return {
      id: extension.name,
      package: `${extension.importFrom} ${extension.version}`,
      importLine: importLineOf(mount),
      call: mount.call,
      optionsRequired: extension.optionsRequired,
      ...(diff === undefined ? {} : { diff }),
      variables: extension.variables,
      hosts: extension.hosts,
    };
  });
}

/**
 * Says what Check found for the picked extension: running, still offered so not mounted, or mounted with the doctor's lines on its mount.
 * @param picked The extension being added.
 * @param choices The extensions still offered after the doctor ran again.
 * @param data Integrations' data after the doctor ran again.
 * @param checking True while the doctor runs.
 * @returns What Check found.
 */
export function addCheckOf(
  picked: AddChoice,
  choices: readonly AddChoice[],
  data: IntegrationsData,
  checking: boolean,
): AddCheck {
  if (checking) return { kind: 'checking' };
  if (choices.some((choice) => choice.id === picked.id)) return { kind: 'missing' };
  const detail = Object.values(data.details).find((each) =>
    each.properties.some((line) => line.label === packageLabel && line.value === picked.id),
  );
  const lines = detail?.checks ?? [];
  return { kind: 'mounted', checks: [{ name: `${picked.id} is mounted`, state: 'ok' }, ...lines] };
}

/**
 * Reads every mounted extension, a page after another.
 * @param client The client for this request.
 * @returns Every extension as one answer, or the refusal.
 */
export async function everyExtension(client: Client): Promise<Outcome<OutputOf<'extensions'>>> {
  const pages = await everyPage(async (cursor) =>
    client.call('extensions', { limit: 200, ...(cursor === undefined ? {} : { cursor }) }),
  );
  if (!pages.ok) return pages;
  const [first] = pages.value;
  return {
    ok: true,
    value: { ...first, mounts: pages.value.flatMap((page) => page.mounts), nextCursor: null },
  };
}

/**
 * Reads every mounted extension for the Integrations screen, and edgar.config.ts for the change that adds one; the extensions route runs the doctor for each, and the settings route answers only an admin.
 * @param client The client for this request.
 * @returns The screen's data and the extensions still to add, or the refusal that denies the page.
 */
export async function loadIntegrations(client: Client): Promise<IntegrationsLoad> {
  const [extensions, settings] = await Promise.all([
    everyExtension(client),
    client.call('settings', {}),
  ]);
  if (!extensions.ok && refusalStateOf(extensions.error) === 'denied') {
    return { kind: 'refused', refusal: extensions.error };
  }
  const file = settings.ok
    ? settings.value.files.find((entry) => entry.file === 'edgar.config.ts')?.content
    : undefined;
  return {
    kind: 'loaded',
    integrations: remoteOf(
      extensions.ok ? { ok: true, value: integrationsOf(extensions.value) } : extensions,
    ),
    choices: extensions.ok ? choicesOf(extensions.value.available, file) : [],
  };
}
