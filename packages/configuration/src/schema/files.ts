import { findingAuthor, incidentAuthor, skillName } from '@edgar/core';
import { z } from 'zod';
import { MountId, ProjectName, VariableName, WorkspaceName, WorkspaceTitle } from './names';

/** A role in the workspace or in one project: a viewer reads, an operator also acts on runs, an admin also edits settings. */
export const Role = z.enum(['viewer', 'operator', 'admin']);
/** A role in the workspace or in one project. */
export type Role = z.infer<typeof Role>;

const standing = z.enum(['none', ...Role.options]);

const grant = z.strictObject({
  email: z.string().max(254).toLowerCase().pipe(z.email()),
  role: standing,
  project: ProjectName.optional(),
  github_id: z.int().positive('use the numeric GitHub user id, a whole number above 0').optional(),
});

/** `[access]`: the roles a person starts with, which the database stores at their first sign-in and holds from then on, and how many days an invitation waits. `default_role` (none unless set) applies only to an email with no grant at all; an email with any grant holds its workspace grant or none. */
export const AccessSection = z.strictObject({
  default_role: standing.default('none'),
  invitation_days: z.int().min(1).max(7).default(7),
  grants: z
    .array(grant)
    .max(500)
    .default([])
    .refine(
      (grants) =>
        new Set(grants.map((entry) => `${entry.email} ${entry.project ?? ''}`)).size ===
        grants.length,
      'give each email at most one grant for the workspace and one per project',
    )
    .refine((grants) => {
      const linked = grants.flatMap((entry) =>
        entry.github_id === undefined ? [] : [[entry.github_id, entry.email] as const],
      );
      return (
        new Set(linked.map(([id]) => id)).size ===
        new Set(linked.map(([id, email]) => `${id} ${email}`)).size
      );
    }, 'give each github_id to one email only; remove it from the grants of the other email'),
});
/** `[access]`, parsed. */
export type AccessSection = z.infer<typeof AccessSection>;

/** How many days finished runs are kept when edgar.toml names no retention. */
export const DEFAULT_RETENTION_DAYS = 90;

/** How many days a failed run keeps its slot when edgar.toml names none, so a person can retry it the next day with its work in place. */
const DEFAULT_SLOT_DAYS = 2;

/** `[retention]`: how long finished runs and everything they recorded are kept, in whole days, or "forever"; and how many whole days a failed run keeps its slot, the checkout it worked in. */
export const RetentionSection = z.strictObject({
  days: z
    .union(
      [
        z.literal('forever'),
        z
          .int()
          .min(1, 'keep runs at least 1 day; set days to 1 or more, or "forever"')
          .max(3650, 'keep runs at most 3650 days; set days to 3650 or less, or "forever"'),
      ],
      'use a whole number of days from 1 to 3650, or "forever"',
    )
    .default(DEFAULT_RETENTION_DAYS),
  slot_days: z
    .int('set slot_days to a whole number of days')
    .min(1, "keep a failed run's slot at least 1 day; set slot_days to 1 or more")
    .max(3650, "keep a failed run's slot at most 3650 days; set slot_days to 3650 or less")
    .default(DEFAULT_SLOT_DAYS),
});
/** `[retention]`, parsed. */
export type RetentionSection = z.infer<typeof RetentionSection>;

/** The run limits when edgar.toml names none: three implement attempts, three CI reruns of a failing check, thirty minutes of CI, ten pull requests an hour and forty a day, three runs in triage at once, three review rounds, a large-change notice past 200 diff lines, and no new run on a worker with less than 2 GB of free disk. */
export const DEFAULT_LIMITS = {
  max_attempts: 3,
  max_repairs: 3,
  ci_wait_minutes: 30,
  prs_per_hour: 10,
  prs_per_day: 40,
  triage_concurrency: 3,
  review_passes: 3,
  large_diff_lines: 200,
  min_free_disk_gb: 2,
} as const;

/** The package registries sessions and checks reach on port 443 when `[sandbox] registry_hosts` names none: Go's module proxy and checksum database, npm and Yarn, PyPI and crates.io. */
export const DEFAULT_REGISTRY_HOSTS = [
  'proxy.golang.org',
  'sum.golang.org',
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'index.crates.io',
  'static.crates.io',
] as const;

/** A host name a session's registry tunnel may reach on 443: lowercase labels joined by dots, with no scheme, path, port or wildcard. */
const RegistryHost = z
  .string()
  .max(253, 'keep a host name to 253 characters')
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/,
    'name a host in lowercase, such as registry.npmjs.org, with no scheme, path, port or wildcard',
  );

/** `[sandbox]` of edgar.toml: the package registries sessions and checks reach on port 443, which replace the defaults when set. */
const SandboxSection = z.strictObject({
  registry_hosts: z
    .array(RegistryHost)
    .max(50, 'name at most 50 registry hosts')
    .refine((hosts) => new Set(hosts).size === hosts.length, 'name each registry host once')
    .default([...DEFAULT_REGISTRY_HOSTS]),
});

/**
 * A whole number from 1 to a ceiling, with the setting's default.
 * @param name The setting, for the message.
 * @param max The largest value.
 * @param fallback The default.
 * @returns The schema.
 */
function limit(name: string, max: number, fallback: number) {
  return z
    .int(`set ${name} to a whole number`)
    .min(1, `set ${name} to 1 or more`)
    .max(max, `set ${name} to ${max} or less`)
    .default(fallback);
}

/**
 * A money cap in dollars above 0, absent for none.
 * @param name The setting, for the message.
 * @returns The schema.
 */
function spendCap(name: string) {
  return z
    .number(`set ${name} to a number of dollars`)
    .positive(`set ${name} above 0`)
    .max(1_000_000, `set ${name} to 1000000 or less`)
    .optional();
}

/** `[limits]`: how far a run goes before Edgar stops, declines or waits: implement attempts after a refused verify, CI reruns of a failing check, minutes the CI stage waits on the forge, pull requests opened across the workspace in an hour and in a day, card runs in triage at once, and review rounds; the diff lines past which a pull request body says it is a large change, off at 0; the free disk in gigabytes below which a worker starts no new run, off at 0; the dollars one Chat answer may spend, uncapped when absent; the dollars the workspace may spend in a UTC day and in a UTC month before no new run starts, uncapped when absent; and the dollars one run may spend before it asks a person for more, uncapped when absent and never above the daily cap. */
export const LimitsSection = z
  .strictObject({
    max_attempts: limit('max_attempts', 20, DEFAULT_LIMITS.max_attempts),
    max_repairs: limit('max_repairs', 10, DEFAULT_LIMITS.max_repairs),
    ci_wait_minutes: limit('ci_wait_minutes', 1440, DEFAULT_LIMITS.ci_wait_minutes),
    prs_per_hour: limit('prs_per_hour', 1000, DEFAULT_LIMITS.prs_per_hour),
    prs_per_day: limit('prs_per_day', 10_000, DEFAULT_LIMITS.prs_per_day),
    triage_concurrency: limit('triage_concurrency', 64, DEFAULT_LIMITS.triage_concurrency),
    review_passes: limit('review_passes', 20, DEFAULT_LIMITS.review_passes),
    large_diff_lines: z
      .int('set large_diff_lines to a whole number of lines')
      .min(0, 'set large_diff_lines to 0 or more; 0 turns the notice off')
      .max(100_000, 'set large_diff_lines to 100000 or less')
      .default(DEFAULT_LIMITS.large_diff_lines),
    min_free_disk_gb: z
      .number('set min_free_disk_gb to a number of gigabytes')
      .min(0, 'set min_free_disk_gb to 0 or more; 0 turns the floor off')
      .max(10_000, 'set min_free_disk_gb to 10000 or less')
      .default(DEFAULT_LIMITS.min_free_disk_gb),
    chat_answer_usd: z
      .number('set chat_answer_usd to a number of dollars')
      .positive('set chat_answer_usd above 0')
      .max(1000, 'set chat_answer_usd to 1000 or less')
      .optional(),
    write_usd: z
      .number('set write_usd to a number of dollars')
      .positive('set write_usd above 0')
      .max(1000, 'set write_usd to 1000 or less')
      .optional(),
    daily_usd: spendCap('daily_usd'),
    monthly_usd: spendCap('monthly_usd'),
    run_usd: spendCap('run_usd'),
  })
  .refine(
    (limits) =>
      limits.run_usd === undefined ||
      limits.daily_usd === undefined ||
      limits.run_usd <= limits.daily_usd,
    {
      path: ['run_usd'],
      message: 'keep run_usd at or below daily_usd; lower run_usd, or raise daily_usd first',
    },
  );
/** `[limits]`, parsed. */
export type LimitsSection = z.infer<typeof LimitsSection>;

/** A wait as `[reminders]` writes it: a whole number of minutes or hours, such as 30m or 4h. */
const waitPattern = /^([1-9]\d{0,3})([mh])$/;

/** Quiet hours as `[reminders]` writes them: two 24-hour clock times, such as 20:00-08:00. */
const quietPattern = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Reads a wait of `[reminders]` in minutes.
 * @param wait The wait as written, such as 30m or 4h.
 * @returns The minutes, or undefined when it is not written that way.
 */
export function waitMinutes(wait: string): number | undefined {
  const match = waitPattern.exec(wait);
  if (match === null) return undefined;
  return Number(match[1]) * (match[2] === 'h' ? 60 : 1);
}

/**
 * Reads the quiet hours of `[reminders]` as minutes after midnight; the window runs past midnight when it ends before it starts.
 * @param quiet The quiet hours as written, such as 20:00-08:00, or off.
 * @returns Where the window starts and ends, or undefined for off, a malformed value or a window of no length.
 */
export function quietMinutes(
  quiet: string,
): { readonly from: number; readonly to: number } | undefined {
  const match = quietPattern.exec(quiet);
  if (match === null) return undefined;
  const [from, to] = [
    Number(match[1]) * 60 + Number(match[2]),
    Number(match[3]) * 60 + Number(match[4]),
  ];
  return from === to ? undefined : { from, to };
}

/**
 * A wait of `[reminders]` between two bounds, with its default.
 * @param name The setting, for the message.
 * @param bounds The shortest and longest wait, in minutes and as written.
 * @param fallback The default, as written.
 * @returns The schema.
 */
function wait(
  name: string,
  bounds: { readonly least: number; readonly most: number; readonly words: string },
  fallback: string,
) {
  return z
    .string(`set ${name} to a wait such as 30m or 4h`)
    .refine((value) => {
      const minutes = waitMinutes(value);
      return minutes !== undefined && minutes >= bounds.least && minutes <= bounds.most;
    }, `set ${name} to minutes or hours ${bounds.words}, such as 30m or 4h`)
    .default(fallback);
}

/** `[reminders]`: whether EDGAR reminds the person a waiting run waits on, off unless set; how long a run waits before the first reminder and between the ones after it; and the quiet hours with no reminder, in the zone EDGAR_TIME_ZONE names, off unless set. */
const RemindersSection = z.strictObject({
  enabled: z.boolean('set enabled to true or false').default(false),
  first_after: wait('first_after', { least: 5, most: 1440, words: 'from 5m to 24h' }, '1h'),
  every: wait('every', { least: 15, most: 10_080, words: 'from 15m to 168h' }, '4h'),
  quiet: z
    .string('set quiet to off, or to two times such as 20:00-08:00')
    .refine(
      (value) => value === 'off' || quietMinutes(value) !== undefined,
      'set quiet to off, or to two different 24-hour times such as 20:00-08:00',
    )
    .default('off'),
});

/** `[checks]` of the workspace file: `scripts`, a folder relative to the workspace root whose top-level files every project check and setup step finds first on its PATH, as read-only copies; unset by default. */
const ChecksSection = z.strictObject({
  scripts: z
    .string()
    .min(1, 'name a folder inside the workspace, such as bin')
    .max(200, 'keep the scripts folder to 200 characters')
    .refine(
      (folder) => !folder.includes('\0') && !/^([/\\]|[A-Za-z]:)/.test(folder),
      'use a folder relative to the workspace root, such as bin',
    )
    .refine(
      (folder) => folder.split(/[/\\]/).every((part) => part !== '..' && part !== '.'),
      "keep the scripts folder inside the workspace; remove '.' and '..'",
    )
    .optional(),
});

/** The variable that holds the database URL when edgar.toml names none. */
export const DEFAULT_DATABASE_URL_VARIABLE = 'EDGAR_DATABASE_URL';

/** The variable holding the URL of the application role, which every connection but the migrator uses. */
export const DEFAULT_APPLICATION_URL_VARIABLE = 'EDGAR_APPLICATION_DATABASE_URL';
/** The port edgard listens on when edgar.toml names none. */
export const DEFAULT_PORT = 4100;

const workflowName = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, 'use a workflow name such as card.to-pr');

/** `[workflows."<name>"]`: one table of knobs per workflow, such as `[workflows."card.to-pr"]`; each value is a number, a text or a boolean, and the worker checks every knob against its workflow's own schema at start. */
const WorkflowKnobs = z.record(
  workflowName,
  z.record(
    z.string().max(100),
    z.union(
      [z.number(), z.string().max(200), z.boolean()],
      'set each workflow knob to a number, a text or true or false',
    ),
  ),
);

/** `[modes]`: the tools each run mode allows, by mode, such as `reviewer = ["fs.read", "shell.readonly"]`; a mode it names takes these tools. Only the six built-in mode names are accepted; the worker checks every name and tool at start. */
const ModesSection = z.record(
  z
    .string()
    .regex(
      /^[a-z][a-z0-9_]{0,39}$/,
      'use a built-in mode name: interactive, feeder_team, feeder_outside, reviewer, bouncer or investigate',
    ),
  z.array(z.string().min(1).max(113), 'list the tools of a mode, such as ["fs.read"]').max(64),
);

/** The root `edgar.toml` of a workspace. Unknown keys are refused; `[workflows."<name>"]` sets a workflow's knobs for every project, and `[modes]` the tools each run mode allows. */
export const WorkspaceFile = z.strictObject({
  workspace: z.strictObject({
    name: WorkspaceName,
    title: WorkspaceTitle.optional(),
    projects: z.array(ProjectName).default([]),
  }),
  database: z
    .strictObject({
      url_variable: VariableName.default(DEFAULT_DATABASE_URL_VARIABLE),
      application_url_variable: VariableName.default(DEFAULT_APPLICATION_URL_VARIABLE),
    })
    .default({
      url_variable: DEFAULT_DATABASE_URL_VARIABLE,
      application_url_variable: DEFAULT_APPLICATION_URL_VARIABLE,
    }),
  server: z
    .strictObject({ port: z.int().min(1).max(65_535).default(DEFAULT_PORT) })
    .default({ port: DEFAULT_PORT }),
  access: AccessSection.default({ default_role: 'none', invitation_days: 7, grants: [] }),
  workers: z
    .strictObject({
      processes: z.union([z.literal('auto'), z.int().min(1).max(64)]).default('auto'),
      slots: z.int().min(1).max(16).default(1),
    })
    .default({ processes: 'auto', slots: 1 }),
  retention: RetentionSection.default({
    days: DEFAULT_RETENTION_DAYS,
    slot_days: DEFAULT_SLOT_DAYS,
  }),
  limits: LimitsSection.default(DEFAULT_LIMITS),
  reminders: RemindersSection.optional(),
  agents: z
    .strictObject({
      skills: z.array(skillName).max(32).default([]),
      skills_on_demand: z.boolean('set skills_on_demand to true or false').default(false),
      tool_output_cap: z
        .int('set tool_output_cap to a whole number of characters')
        .min(1000, 'set tool_output_cap to at least 1000 characters')
        .max(150_000, 'set tool_output_cap to at most 150000 characters')
        .optional(),
    })
    .default({ skills: [], skills_on_demand: false }),
  routing: z.strictObject({ default_project: ProjectName.optional() }).optional(),
  checks: ChecksSection.optional(),
  sandbox: SandboxSection.default({ registry_hosts: [...DEFAULT_REGISTRY_HOSTS] }),
  workflows: WorkflowKnobs.default({}),
  modes: ModesSection.default({}),
});
/** The root `edgar.toml` of a workspace, parsed. */
export type WorkspaceFile = z.infer<typeof WorkspaceFile>;

const stateName = z
  .string()
  .trim()
  .min(1, 'name the state as the tracker shows it, such as In Progress')
  .max(200, 'keep a state name to 200 characters')
  .optional();

/** `statuses` of a feeder: the tracker state its cards move to at each stage of a run; a stage left out moves nothing. */
const FeederStatuses = z.strictObject({
  working: stateName,
  review: stateName,
  waiting: stateName,
  testing: stateName,
  done: stateName,
});

/** `batch` of a feeder: how many of its findings one change may fix, and how long a new finding waits for the others of its sweep. */
const FeederBatch = z.strictObject({
  max: z
    .int()
    .min(2, 'a batch holds at least 2 cards; leave batch out to work each card alone')
    .max(20, 'a batch holds at most 20 cards')
    .default(8),
  wait_minutes: z
    .int()
    .min(1, 'wait at least 1 minute, or the batch could gather nothing')
    .max(60, 'wait at most 60 minutes for the rest of a sweep')
    .default(15),
});

/** The starts of the author ids only a machine writes, which `trust = "team"` covers. */
const machineStarts: ReadonlySet<string> = new Set([incidentAuthor, findingAuthor]);

const feeder = z
  .strictObject({
    mount: MountId.refine(
      (mount) => mount !== 'none',
      '"none" means no tracker, so it cannot name a mount; give the extension another mount id',
    ),
    name: MountId.optional(),
    poll_seconds: z
      .int()
      .min(10, 'poll at most every 10 seconds; set poll_seconds to 10 or more')
      .max(86_400, 'poll at least once a day; set poll_seconds to 86400 or less')
      .default(60),
    workflow: workflowName,
    tracker: MountId.default('none'),
    trust: z
      .enum(
        ['authors', 'team'],
        'use authors, or team for a log feeder whose incidents come from your own services',
      )
      .default('authors'),
    team_authors: z
      .array(
        z
          .string()
          .max(64, 'keep an author start to 64 characters')
          .regex(
            /^[a-z][a-z0-9-]*:$/,
            'name the start of an author id with its colon, such as user:',
          )
          .refine(
            (start) => !machineStarts.has(start),
            'a machine writes these items; set trust = "team" instead',
          ),
      )
      .min(1, 'name at least one author start, or leave team_authors out')
      .max(5, 'name at most 5 author starts')
      .optional(),
    mentions: z
      .array(z.string().min(1).max(100, 'keep a mention to 100 characters'))
      .min(1, 'name at least one handle or word, or leave mentions out for @edgar')
      .max(10, 'name at most 10 handles or words')
      .optional(),
    silent_after_days: z
      .int('set silent_after_days to a whole number of days')
      .min(1, 'wait at least 1 day; set silent_after_days to 1 or more')
      .max(365, 'wait at most a year; set silent_after_days to 365 or less')
      .optional(),
    pause_after_nothing: z
      .int('set pause_after_nothing to a whole number of cards')
      .min(1, 'count at least 1 card; set pause_after_nothing to 1 or more')
      .max(50, 'count at most 50 cards; set pause_after_nothing to 50 or less')
      .optional(),
    statuses: FeederStatuses.optional(),
    batch: FeederBatch.optional(),
    label: z
      .string()
      .max(40, 'keep a label to 40 characters')
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use a short label such as prod-error')
      .optional(),
  })
  .transform((entry) => ({ ...entry, name: entry.name ?? entry.mount }));

/**
 * Builds the schema of a named shell command, a check or a setup step.
 * @param noun What the command is called in the messages.
 * @param example A name the messages suggest.
 * @returns The schema.
 */
function command(noun: string, example: string) {
  return z.strictObject({
    name: z
      .string()
      .max(40, `keep a ${noun} name to 40 characters or fewer`)
      .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, `use a ${noun} name such as ${example}`),
    run: z
      .string()
      .min(1, `give the ${noun} a shell command to run`)
      .max(
        500,
        'keep the command to 500 characters; move a longer one into a script in the repository',
      )
      .refine((text) => !text.includes('\0'), 'remove the NUL character from the command'),
  });
}

/** The longest a check or a setup step may run, in seconds: two hours. */
const MAX_CHECK_SECONDS = 7200;

/**
 * Builds the schema of how many seconds a check or a setup step may run.
 * @param noun What the command is called in the messages.
 * @returns The schema.
 */
function seconds(noun: string) {
  return z
    .int('set timeout_seconds to a whole number of seconds')
    .min(1, `give a ${noun} at least 1 second; set timeout_seconds to 1 or more`)
    .max(
      MAX_CHECK_SECONDS,
      `a ${noun} runs at most ${MAX_CHECK_SECONDS} seconds; lower timeout_seconds`,
    )
    .optional();
}

/** The folder inside the repository a check or a setup step runs in. */
const folder = z
  .string()
  .regex(
    /^(?!\.{1,2}(?:\/|$))(?!.*\/\.{1,2}(?:\/|$))[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/,
    'name a folder inside the repository, such as web or services/api, with no .. and no leading /',
  )
  .optional();

/** `[[checks]]` of a project file: a named command, whether a failure blocks the change, how long it may run, the paths it watches and the folder it runs in; a key left out takes its default when a run reads the project. */
const check = command('check', 'unit-tests').extend({
  required: z.boolean('set required to true or false').optional(),
  timeout_seconds: seconds('check'),
  paths: z
    .array(
      z
        .string()
        .min(1, 'remove the empty path glob')
        .max(200, 'keep a path glob to 200 characters'),
    )
    .max(20, 'name at most 20 path globs')
    .optional(),
  cwd: folder,
});

/** `[[setup]]` of a project file: a named command, what it may write, the project's cache (the default) or the checkout too, how long it may run and the folder it runs in; a key left out takes its default when a run reads the project. */
const setupStep = command('setup step', 'native-libraries').extend({
  writes: z.enum(['cache', 'checkout'], 'set writes to cache or checkout').optional(),
  timeout_seconds: seconds('setup step'),
  cwd: folder,
});

/** How long one turn of an agent step may run when its stage names no `timeout_minutes`: four hours, the most a session unit lives. */
export const DEFAULT_STAGE_TIMEOUT_MINUTES = 240;

/** `[stages.<step>]` of a project file, by agent step such as implement: how many minutes one turn may take before Edgar stops its session, at most the 240 minutes a session unit lives; the agent that runs it in place of the workflow's own; whether a person approves before it starts; and whether it runs at all, which the worker checks at start against the stages a workflow lets a project turn off. */
const ProjectStages = z.record(
  z
    .string()
    .max(40, 'keep a stage name to 40 characters')
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, 'name a stage by its agent step, such as implement'),
  z.strictObject({
    timeout_minutes: z
      .int('set timeout_minutes to a whole number of minutes')
      .min(1, 'give a stage at least 1 minute; set timeout_minutes to 1 or more')
      .max(
        DEFAULT_STAGE_TIMEOUT_MINUTES,
        'a session unit stops after 240 minutes; set timeout_minutes to 240 or less',
      )
      .default(DEFAULT_STAGE_TIMEOUT_MINUTES),
    agent: z
      .string()
      .max(40, 'keep an agent name to 40 characters')
      .regex(/^[a-z][a-z0-9-]*$/, 'name the agent by its AGENT.md name, such as reviewer')
      .optional(),
    approval: z.enum(['none', 'before'], 'set approval to "none" or "before"').default('none'),
    enabled: z.boolean().default(true),
  }),
);

/** One `protected` glob of a project file: a path glob relative to the repository root, such as `certs/**`, that never leaves it. */
const protectedGlob = z
  .string()
  .min(1, 'give each protected glob at least one character')
  .max(200, 'keep each protected glob to 200 characters')
  .refine(
    (glob) => !glob.includes('\0') && !/^([/\\]|[A-Za-z]:)/.test(glob),
    'use a path relative to the repository root, such as certs/**',
  )
  .refine(
    (glob) => !glob.split(/[/\\]/).includes('..'),
    "keep each protected glob inside the repository; remove '..'",
  );

/** `[routing]` of a project file: the names, besides the project's own, that route an item of a shared feeder mount to this project when a label or the item's text names one. */
const ProjectRouting = z.strictObject({
  aliases: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'give each alias at least one character')
        .max(80, 'keep an alias to 80 characters'),
    )
    .max(20, 'give a project at most 20 aliases')
    .default([]),
});

/** One value of a `[stack.environment]` template: one line with no single quote, whose only placeholders are `{slot}` and `{port:N}`. */
const stackTemplate = z
  .string()
  .max(500, 'keep each stack variable to 500 characters')
  .regex(/^[^\n\r\0']*$/, 'use a value with no line break and no single quote')
  .refine(
    (value) => !/\{(?!slot\}|port:\d{1,5}\})[^}]*\}/.test(value),
    'use only the placeholders {slot} and {port:N}',
  );

/** One `[[stack.screenshots]]` entry: the name of its image, the stack variable that holds the loopback port it opens, and the path it opens there. */
const StackScreenshot = z.strictObject({
  name: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9-]{0,62}$/,
      'name a screenshot in lowercase letters, digits and dashes',
    ),
  port_variable: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'name a variable of [stack.environment]'),
  path: z
    .string()
    .regex(
      /^\/[A-Za-z0-9._~/%?=&+-]{0,199}$/,
      'use a path that starts with / and holds only letters, digits and ._~/%?=&+-',
    )
    .default('/'),
  paths: z
    .array(protectedGlob)
    .min(1, 'name at least one path glob, such as web/**, or leave paths out')
    .max(20, 'name at most 20 path globs')
    .optional(),
});

/**
 * Says whether each screenshot has a name of its own and opens a port the stack owns: a variable of `[stack.environment]` whose template is one `{port:N}`.
 * @param stack The parsed `[stack]`.
 * @returns True when every screenshot is sound.
 */
function screenshotsSound(stack: {
  readonly environment: Readonly<Record<string, string>>;
  readonly screenshots: readonly { readonly name: string; readonly port_variable: string }[];
}): boolean {
  const names = new Set(stack.screenshots.map((shot) => shot.name));
  return (
    names.size === stack.screenshots.length &&
    stack.screenshots.every((shot) =>
      /^\{port:\d{1,5}\}$/.test(stack.environment[shot.port_variable] ?? ''),
    )
  );
}

/** `[stack]` of a project file: the pool of stack slots its runs lease, how far apart each slot's ports are, how long a new stack may take to turn healthy, the template of the variables its checks and sessions get, the free disk and memory one more stack needs, and the pages of the stack to take screenshots of for the pull request. */
const ProjectStack = z
  .strictObject({
    pool: z
      .int()
      .min(1, 'give the stack a pool of at least 1 slot')
      .max(16, 'give the stack a pool of at most 16 slots')
      .default(1),
    stride: z
      .int()
      .min(1, 'set stride to 1 or more')
      .max(10_000, 'set stride to 10000 or less')
      .default(1000),
    health_timeout_seconds: z
      .int()
      .min(1, 'wait at least 1 second; set health_timeout_seconds to 1 or more')
      .max(3600, 'wait at most an hour; set health_timeout_seconds to 3600 or less')
      .default(300),
    environment: z
      .record(z.string(), stackTemplate)
      .refine(
        (values) =>
          Object.keys(values).every(
            (name) =>
              /^[A-Z][A-Z0-9_]*$/.test(name) && !/^(COMPOSE_|DOCKER_|EDGAR_STACK_)/.test(name),
          ),
        'name each stack variable in upper snake case, not starting with COMPOSE_, DOCKER_ or EDGAR_STACK_',
      )
      .default({}),
    needs: z
      .strictObject({
        disk_gb: z.int().min(0).max(100_000).default(0),
        memory_gb: z.int().min(0).max(10_000).default(0),
      })
      .default({ disk_gb: 0, memory_gb: 0 }),
    screenshots: z.array(StackScreenshot).max(10, 'take at most 10 screenshots').default([]),
  })
  .refine(screenshotsSound, {
    message:
      'give each screenshot its own name and a port_variable of [stack.environment] whose value is one {port:N}',
    path: ['screenshots'],
  });

/**
 * What a project sets for one mounted extension, by key; the extension's own schema says which keys and values it takes.
 * shortcut: one flat table; allow tables inside it when an extension needs one.
 */
const ExtensionSettings = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, { error: 'use lowercase letters, digits and _' }),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
);

/** `projects/<name>/edgar.toml`. `protected` under `[project]` lists the path globs agents may edit but the person who merges approves: a change that touches one is pushed, and its pull request names each such path under Open before merge; `never_edit` lists the path globs agents never read or edit: the session guard refuses a read or an edit there, the sandbox makes each existing one read-only, and a push that touches one is refused; a repository without a branch uses its default branch, its `labels` go on every pull request Edgar opens there, and `private` lets those pull requests link the card; `[routing]` lists the aliases an item of a shared feeder mount names this project by; `[[setup]]` are the shell commands that build what the checks need, such as native libraries, into the project's cache once a checkout is made; `[[checks]]` are the shell commands run in the checkout before a pull request opens; each `[[notices]]` entry is a line, such as Frontend affected, that the announcement of a ready pull request carries under its merge risk when the change touches one of its `paths`; `[stages.<step>]` gives an agent step its own `timeout_minutes`, `agent`, `approval` and `enabled`; `[approvals]` `add` lists the gates a person must clear before Edgar acts, `push_branch` or `open_pr`, and only adds to the gates that always hold; each `[[investigate]]` entry reads a log source's last window every so many minutes and files what it finds on a tracker, where `agent = false` files each kind of error with no agent and needs a private first repository; `[releases]` names the extension mount, service and environment a merged fix waits to run in, and how many days before the team is asked to check; `[slot_environment]` names the extension mount that gives each run of the project a running environment, such as a dev stack, once its checkout is set up; `[stack]` runs a dev stack for each run from the project folder's `compose.yaml`, on a slot leased from a pool, in place of `[slot_environment]`; `[extensions.<mount>]` sets, for this project, what the extension mounted under that id lets a project set; `[workflows."<name>"]` sets a workflow's knobs for this project, over edgar.toml's. */
export const ProjectFile = z
  .strictObject({
    project: z.strictObject({
      name: ProjectName,
      description: z.string().max(500).optional(),
      protected: z
        .array(protectedGlob)
        .max(50, 'protect at most 50 globs; cover a folder with one glob such as certs/**')
        .default([]),
      never_edit: z
        .array(protectedGlob)
        .max(50, 'list at most 50 never_edit globs; cover a folder with one glob such as certs/**')
        .default([]),
      analyze: z.boolean().default(false),
      allow_installs: z.boolean('set allow_installs to true or false').default(false),
      bug_labels: z
        .array(z.string().min(1).max(50))
        .min(1, 'list at least one bug label, or leave bug_labels out for "bug"')
        .max(10, 'list at most 10 bug labels')
        .default(['bug']),
    }),
    repositories: z
      .array(
        z.strictObject({
          url: z.url({ protocol: /^https$/, error: 'use an https URL' }),
          branch: z.string().min(1).optional(),
          ci: z.boolean().default(true),
          forge: MountId.optional(),
          sign_off: z.boolean().default(false),
          private: z.boolean().default(false),
          labels: z
            .array(
              z
                .string()
                .min(1, 'give each label a name')
                .max(50, 'keep each label to 50 characters'),
            )
            .max(10, 'name at most 10 labels')
            .default([]),
        }),
      )
      .min(1, 'a project needs at least one repository'),
    feeders: z
      .array(feeder)
      .max(50)
      .default([])
      .refine(
        (feeders) => new Set(feeders.map((entry) => entry.name)).size === feeders.length,
        'give each feeder its own name',
      ),
    checks: z
      .array(check)
      .max(20, 'a project runs at most 20 checks; merge some into one script')
      .default([])
      .refine(
        (checks) => new Set(checks.map((entry) => entry.name)).size === checks.length,
        'give each check its own name; rename or remove the duplicate',
      ),
    notices: z
      .array(
        z.strictObject({
          paths: z
            .array(protectedGlob)
            .min(1, 'name at least one path glob, such as web/**')
            .max(20, 'name at most 20 path globs'),
          text: z
            .string()
            .trim()
            .min(1, 'say what people should know, such as Frontend affected')
            .max(100, 'keep a notice to 100 characters'),
        }),
      )
      .max(10, 'a project has at most 10 notices')
      .default([]),
    setup: z
      .array(setupStep)
      .max(10, 'a project runs at most 10 setup steps; merge some into one script')
      .default([])
      .refine(
        (steps) => new Set(steps.map((entry) => entry.name)).size === steps.length,
        'give each setup step its own name; rename or remove the duplicate',
      ),
    investigate: z
      .array(
        z.strictObject({
          source: MountId,
          tracker: MountId,
          every_minutes: z
            .int()
            .min(5, 'investigate at most every 5 minutes; set every_minutes to 5 or more')
            .max(1440, 'investigate at least once a day; set every_minutes to 1440 or less'),
          agent: z.boolean().default(true),
        }),
      )
      .max(10)
      .default([])
      .refine(
        (entries) => new Set(entries.map((entry) => entry.source)).size === entries.length,
        'give each [[investigate]] entry its own source',
      ),
    routing: ProjectRouting.default({ aliases: [] }),
    stages: ProjectStages.default({}),
    workflows: WorkflowKnobs.default({}),
    approvals: z
      .strictObject({
        add: z
          .array(z.enum(['push_branch', 'open_pr']))
          .max(2, 'list push_branch and open_pr at most once each')
          .default([]),
      })
      .default({ add: [] }),
    releases: z
      .strictObject({
        mount: MountId,
        service: z
          .string()
          .min(1, 'name the service as your releases extension knows it')
          .max(100, 'keep the service name to 100 characters'),
        environment: z
          .string()
          .min(1, 'name the environment, such as production')
          .max(40, 'keep the environment name to 40 characters')
          .default('production'),
        wait_days: z
          .int()
          .min(1, 'wait at least 1 day; set wait_days to 1 or more')
          .max(28, 'wait at most 28 days; set wait_days to 28 or less')
          .default(14),
      })
      .optional(),
    slot_environment: z.strictObject({ mount: MountId }).optional(),
    stack: ProjectStack.optional(),
    extensions: z.record(MountId, ExtensionSettings).default({}),
  })
  .refine((file) => file.stack === undefined || file.slot_environment === undefined, {
    message: 'give a project [stack] or [slot_environment], not both',
    path: ['stack'],
  })
  .refine(
    (file) =>
      file.repositories[0]?.private === true || file.investigate.every((entry) => entry.agent),
    {
      message:
        'a card filed with no agent shows the log lines, so set private = true on the first repository, or leave agent = false out',
      path: ['investigate'],
    },
  );
/** A project's `edgar.toml`, parsed. */
export type ProjectFile = z.infer<typeof ProjectFile>;
