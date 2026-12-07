import { z } from 'zod';
import { Identifier, Instant, Limit, ProjectSlug, Role } from './fields';
import { RunOutcome, RunState } from './runs';

/** One project the person can see, and how many of its runs are running, as the Runs page counts them. */
const ProjectRunning = z.strictObject({ name: ProjectSlug, running: z.number().int().min(0) });

/** A screen an extension adds to the sidebar. */
export const ExtensionScreen = z.strictObject({
  id: z
    .string()
    .max(40)
    .regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().max(60),
  icon: z.string().max(80),
  role: Role,
});

/** An extension screen a person may open, with the mount that serves it at `/x/<mountId>/<id>`. */
const MountScreen = ExtensionScreen.extend({ mountId: z.string().max(60) });

/** Who is signed in, the name they gave themselves or null, their role, how many runs wait on them, how many run in each project they can see, and the extension screens their role opens. */
export const Account = z.strictObject({
  email: z.email().max(320),
  name: z.string().max(120).nullable(),
  role: Role,
  waitingOnYou: z.number().int().min(0),
  running: z.number().int().min(0),
  projects: z.array(ProjectRunning).max(500),
  screens: z.array(MountScreen).max(64),
});

/** The name a person gives themselves: trimmed, 1 to 120 characters, with no control characters. */
export const AccountNameInput = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^\P{Cc}*$/u, 'use no control characters'),
});

/** What leaving the workspace did: the caller's grant is now none, and how many of their model keys were retired. */
export const AccountLeft = z.strictObject({
  left: z.literal(true),
  keysRemoved: z.number().int().min(0),
});

/** A page of a list: the cursor the page before gave, and how many rows to answer. */
export const PageQuery = z.strictObject({
  cursor: z.string().min(1).max(400).optional(),
  limit: Limit,
});

const PageTail = { count: z.number().int().min(0), nextCursor: z.string().max(400).nullable() };

/** One member of the workspace by email, with their workspace role. */
export const Member = z.strictObject({
  email: z.email().max(320),
  role: z.enum(['none', 'viewer', 'operator', 'admin']),
  lastSeenAt: Instant.nullable(),
});

/** A page of the workspace's members and their roles, by email; `count` covers every member, and `nextCursor` is null on the last page. */
export const Members = z.strictObject({
  members: z.array(Member).max(200),
  ...PageTail,
});

/** Which member an Admin acts on, by email. */
export const MemberTarget = z.strictObject({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email()),
});

/** The workspace role an Admin gives a member. */
export const MemberRoleInput = z.strictObject({
  ...MemberTarget.shape,
  role: z.enum(['viewer', 'operator', 'admin']),
});

/** Which member an Admin links to a chat account, and the address the chat service knows them by when it is not the one they signed in with; quiet links it without the direct message that confirms the link. */
export const MemberChatLinkInput = z.strictObject({
  ...MemberTarget.shape,
  chatEmail: MemberTarget.shape.email,
  quiet: z.boolean().optional(),
});

/** The member whose chat account an Admin linked, and the handle direct messages now go to; never its user id. */
export const MemberChatLinked = z.strictObject({
  email: z.email().max(320),
  handle: z.string().min(1).max(120),
});

/** An invitation waiting for someone to sign in with its email: the role it gives, who sent it (null for the server's command line), and whether it expired. */
export const Invitation = z.strictObject({
  email: z.email().max(320),
  role: z.enum(['viewer', 'operator', 'admin']),
  invitedBy: z.email().max(320).nullable(),
  createdAt: Instant,
  expiresAt: Instant,
  state: z.enum(['pending', 'expired']),
});

/** A page of the invitations not yet accepted or revoked, oldest first. */
export const Invitations = z.strictObject({
  invitations: z.array(Invitation).max(200),
  ...PageTail,
});

/** An invitation an Admin revoked. */
export const InvitationRevoked = z.strictObject({ revoked: z.literal(true) });

/** A member an Admin took out of the workspace, and how many of their model keys were retired. */
export const MemberRemoved = z.strictObject({
  removed: z.literal(true),
  keysRemoved: z.number().int().min(0),
});

/** One line of the doctor's report. */
export const DoctorCheck = z.strictObject({
  name: z.string().max(200),
  status: z.enum(['pass', 'skip', 'warn', 'fail']),
  detail: z.string().max(2000),
  fix: z.string().max(2000).optional(),
  code: z.string().max(120).optional(),
});

/** The doctor's report. */
export const DoctorReport = z.strictObject({
  ok: z.boolean(),
  checks: z.array(DoctorCheck).max(500),
});

/** A page of the doctor's report: `ok` and `count` cover every check, and `nextCursor` is null on the last page. */
export const DoctorPage = z.strictObject({
  ok: z.boolean(),
  checks: z.array(DoctorCheck).max(200),
  ...PageTail,
});

/** An extension this EDGAR ships that no mount uses: where to import it from, whether its call needs options, the variables it reads by name, with `set` only when the doctor checked that name, and the hosts it may reach. */
const AvailableExtension = z.strictObject({
  name: z.string().max(60),
  version: z.string().max(40),
  importFrom: z.string().max(200),
  exportName: z.string().max(60),
  optionsRequired: z.boolean(),
  variables: z
    .array(z.strictObject({ name: z.string().max(120), set: z.boolean().optional() }))
    .max(50),
  hosts: z.array(z.string().max(253)).max(20),
});

/** A page of the mounted extensions in mount order, what each provides, their screens, the variables each reads by name and whether each is set, never a value, and how each stands by the doctor: its first failing line, else its first warning, else a pass. `available` lists, on every page, the built-in extensions no mount uses. */
export const Extensions = z.strictObject({
  mounts: z
    .array(
      z.strictObject({
        mountId: z.string().max(60),
        name: z.string().max(60),
        version: z.string().max(40),
        capabilities: z.array(z.string().max(40)).max(20),
        screens: z.array(ExtensionScreen).max(20),
        variables: z.array(z.strictObject({ name: z.string().max(120), set: z.boolean() })).max(50),
        status: z.enum(['pass', 'warn', 'fail']),
        detail: z.string().max(2000).optional(),
        fix: z.string().max(2000).optional(),
      }),
    )
    .max(200),
  available: z.array(AvailableExtension).max(50),
  ...PageTail,
});

const ConfigurationFile = z.enum(['edgar.toml', 'edgar.config.ts']);

/** The configuration files with their hashes, the variables the configuration declares by name with whether each is set, never a value, the last doctor report, and this deployment: the release it runs and the public address its links start with, when it has one. */
export const Settings = z.strictObject({
  deployment: z.strictObject({
    release: z.string().max(120),
    publicAddress: z.url().max(2048).optional(),
  }),
  files: z
    .array(
      z.strictObject({
        file: ConfigurationFile,
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        content: z.string().max(262144),
      }),
    )
    .max(2),
  variables: z.array(z.strictObject({ name: z.string().max(120), set: z.boolean() })).max(500),
  report: DoctorReport,
});

/** A configuration change: the whole new text of one file, against the hash it was edited from. */
export const SettingsChange = z.strictObject({
  file: ConfigurationFile,
  baseSha256: z.string().regex(/^[0-9a-f]{64}$/),
  content: z.string().max(262144),
});

/** What a change would do: the diff and the doctor report, nothing written. */
export const SettingsPreview = z.strictObject({
  diff: z.string().max(524288),
  report: DoctorReport,
});

/** A written change: applied in place, or restarting for an `edgar.config.ts` change. */
export const SettingsApplied = z.strictObject({
  outcome: z.enum(['applied', 'restarting']),
  report: DoctorReport,
});

/** A usage window, how to group it and a page of its rows; at most 92 days, counting both ends, as calendar days in `zone` (UTC by default). `project` narrows it to one project. A step groups by the name of the step that spent, a model by the model the proxy priced. The cursor is the place of the last row of the page before. */
export const UsageQuery = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    project: ProjectSlug.optional(),
    zone: z
      .string()
      .max(64)
      .refine(
        (zone) => zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone),
        'zone must be an IANA time zone, such as Europe/Paris',
      )
      .default('UTC'),
    by: z.enum(['day', 'project', 'agent', 'runtime', 'run', 'step', 'model']).default('day'),
    cursor: z.string().min(1).max(400).optional(),
    limit: Limit,
  })
  .refine((query) => query.from <= query.to, { message: 'from must not be after to' })
  .refine((query) => Date.parse(query.to) - Date.parse(query.from) <= 91 * 86400000, {
    message: 'the window is 92 days at most',
  });

/** One money cap of the workspace over the current UTC day or month, in whole cents: the cap, null when none is set, and what every project spent in the window so far. */
const SpendWindow = z.strictObject({
  capCents: z.number().int().min(0).nullable(),
  spentCents: z.number().int().min(0),
});

/** A page of spend and tokens per group, in whole cents estimated at API list prices, with how many runs spent in it, on which runtimes and steps, and the step that spent the most in it; `count` and `totalCents` cover the whole window, and `nextCursor` is null on the last page. `limits` holds the workspace's daily and monthly money caps and whether runs that never started wait for them; it is absent when the reader does not see every project. */
export const Usage = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        key: z.string().max(120),
        project: ProjectSlug.nullable(),
        cents: z.number().int().min(0),
        inputTokens: z.number().int().min(0),
        outputTokens: z.number().int().min(0),
        runs: z.number().int().min(0),
        runtimes: z.array(z.string().max(40)).max(10),
        steps: z.array(z.string().max(120)).max(20),
        costliestStep: z
          .strictObject({ name: z.string().max(120), cents: z.number().int().min(0) })
          .optional(),
      }),
    )
    .max(200),
  count: z.number().int().min(0),
  totalCents: z.number().int().min(0),
  nextCursor: z.string().max(400).nullable(),
  limits: z
    .strictObject({ daily: SpendWindow, monthly: SpendWindow, held: z.boolean() })
    .optional(),
});

/** One pause of new work: who paused it, when and why, and who resumed it when, if anyone has. */
export const PauseEntry = z.strictObject({
  by: z.string(),
  at: Instant,
  reason: z.string(),
  resumedBy: z.string().nullable(),
  resumedAt: Instant.nullable(),
});

/** A card family an open pause lets start: its project's name and the card as the tracker names it. */
export const AllowedCard = z.strictObject({ project: z.string(), ticket: z.string() });

/** Whether new work is paused: the open pause, the card families it lets start, oldest first, how many new runs wait and how many runs carry on, and the last pauses, newest first. */
export const Pause = z.strictObject({
  paused: PauseEntry.nullable(),
  allowed: z.array(AllowedCard),
  waiting: z.int().min(0),
  running: z.int().min(0),
  lately: z.array(PauseEntry).max(10),
});

/** Why an Admin pauses new work, in their words. */
export const PauseInput = z.strictObject({ reason: z.string().trim().min(1).max(500) });

/** The run whose card the open pause lets start. */
export const AllowInput = z.strictObject({ runId: Identifier });

/** The run whose card the open pause takes back, or none to take back every card. */
export const DisallowInput = z.strictObject({ runId: Identifier.optional() });

/** What an audit entry changed: a setting, a member, an invitation or a workspace key. */
const AuditKind = z.enum(['setting', 'member', 'invitation', 'key']);

/** The filters and page of the audit log: `person` keeps the changes the member with that email made, `kind` those of one kind, `since` those made at or after that time, and `offset` skips that many entries, so a page can be reached by its number. */
export const AuditQuery = z.strictObject({
  ...PageQuery.shape,
  person: z.email().max(320).optional(),
  kind: AuditKind.optional(),
  since: Instant.optional(),
  offset: z.coerce.number<string | number>().int().min(0).max(100_000).optional(),
});

/** A page of the audit log, newest first: who did what to what, and when; `actor` is null for the server's own command line, `actorEmail` names the same member by email so a change a member made to themself can be told, `kind` is null for an action of a subject the log does not know, `count` covers every entry the filters keep, and `nextCursor` is null on the last page. */
export const AuditLog = z.strictObject({
  entries: z
    .array(
      z.strictObject({
        at: Instant,
        actor: z.string().max(320).nullable(),
        actorEmail: z.string().max(320).nullable(),
        action: z.string().max(64),
        kind: AuditKind.nullable(),
        target: z.string().max(200),
        detail: z.json(),
      }),
    )
    .max(200),
  ...PageTail,
});

/** Whether claims are held: who held them, since when and why if they said, and how many runs are still claimed or running. */
export const ClaimHold = z.strictObject({
  held: z.boolean(),
  by: z.string().nullable(),
  since: Instant.nullable(),
  reason: z.string().nullable(),
  active: z.int().min(0),
});

/** Why an Admin holds claims, in their words, if they say. */
export const HoldInput = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() });

/** A feeder of a project, how many polls in a row failed since it last moved, and its last failure if it has one: the failure's code, and when, for failures recorded since the time was kept. */
const HealthFeeder = z.strictObject({
  project: ProjectSlug,
  mount: z.string(),
  name: z.string(),
  failures: z.int().min(0),
  lastFailure: z.strictObject({ code: z.string().nullable(), at: Instant.nullable() }).nullable(),
});

/** What an Admin reads to notice trouble without the logs: each feeder's last failure, the messages that died and the writes that failed in the last 24 hours, the runs whose holder's lease expired, the parked runs, whether claims are held, and the free gigabytes of the runs folder on the disk of the host that serves the API, null when the runs folder is unset or cannot be read. */
export const HealthCounters = z.strictObject({
  feeders: z.array(HealthFeeder).max(200),
  deadMessages: z.int().min(0),
  failedWrites: z.int().min(0),
  stranded: z.int().min(0),
  parked: z.int().min(0),
  claimsHeld: z.boolean(),
  runsFreeGb: z.number().min(0).nullable(),
});

/** A mount id in `extensions: [...]`, as a feeder names it. */
const Mount = z
  .string()
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** The feeders of one mount of a project, to turn off or on: the project's slug and the mount's id. */
export const FeedTarget = z.strictObject({ projectId: ProjectSlug, mountId: Mount });

/** The feeders of one mount of a project after an Admin turned them off or on: each by name, and whether it is polled. */
export const FeedSwitch = z.strictObject({
  project: ProjectSlug,
  mount: z.string(),
  feeds: z
    .array(z.strictObject({ name: z.string(), status: z.enum(['active', 'paused']) }))
    .max(100),
});

/** The feeders of one mount of a project to turn off, and why, in the Admin's words, when they give a reason. */
export const FeedPauseInput = z.strictObject({
  projectId: ProjectSlug,
  mountId: Mount,
  reason: z.string().trim().min(1).max(500).optional(),
});

/** Who paused a project's feeders of a mount, by name or email, null when EDGAR or the server's own command line did; when; and why, null when no reason was given. */
const FeedPause = z.strictObject({
  by: z.string().max(320).nullable(),
  at: Instant,
  reason: z.string().max(500).nullable(),
});

/** What a project's feeders of a mount brought in over the last 7 days: every item, those that started a run, those EDGAR declined, and those still open with no run. */
const FeederWeek = z.strictObject({
  came: z.int().min(0),
  started: z.int().min(0),
  declined: z.int().min(0),
  waiting: z.int().min(0),
});

/** One project a mount feeds: its feeders by name, whether they are polled and who paused them, when they last read, how many reads in a row failed and the code of the last failure, and its week. */
const FeederProject = z.strictObject({
  project: ProjectSlug,
  feeds: z.array(z.string().max(120)).max(100),
  status: z.enum(['active', 'paused']),
  paused: FeedPause.nullable(),
  readAt: Instant.nullable(),
  failures: z.int().min(0),
  lastFailure: z.string().max(120).nullable(),
  week: FeederWeek,
});

/** One feeder mount, read for Integrations: each project it feeds, by slug; none when it feeds no project the caller sees. */
export const Feeder = z.strictObject({
  mount: Mount,
  projects: z.array(FeederProject).max(100),
});

/** The feeder mount to read. */
export const FeederTarget = z.strictObject({ mountId: Mount });

/** A page of what a feeder mount brought in, newest first, kept to one project when one is named; `offset` skips that many items, so a page can be reached by its number. */
export const FeederItemsQuery = z.strictObject({
  mountId: Mount,
  project: ProjectSlug.optional(),
  limit: Limit,
  offset: z.coerce.number<string | number>().int().min(0).max(100_000).optional(),
});

/** What became of an item's run: its state, and what it came to when that says more, such as declined. */
const FeederItemRun = z.strictObject({
  runId: Identifier,
  state: RunState,
  outcome: RunOutcome.nullable(),
});

/** One item a feeder brought in: its project and feeder, its title and the start of its text, its link upstream, when it came in, its upstream state, and its run, null when none started. */
const FeederItem = z.strictObject({
  id: z.uuid(),
  project: ProjectSlug,
  feed: z.string().max(120),
  title: z.string().max(300),
  body: z.string().max(4000),
  receivedAt: Instant,
  state: z.enum(['open', 'closed', 'merged']).nullable(),
  run: FeederItemRun.nullable(),
});

/** A page of the items a feeder mount brought in, and how many there are in all. */
export const FeederItems = z.strictObject({
  items: z.array(FeederItem).max(100),
  count: z.number().int().min(0),
});

/** A page of the kinds of error log feeders brought in, newest sighting first, kept to one log feeder or project when named; `offset` skips that many kinds. */
export const ErrorsQuery = z.strictObject({
  source: Mount.optional(),
  project: ProjectSlug.optional(),
  limit: Limit,
  offset: z.coerce.number<string | number>().int().min(0).max(100_000).optional(),
});

/** One kind of error a log feeder brought in to a project: its newest sighting's title and text, how many times it was seen in how many incidents, when first and last, its newest incident's state upstream, and that incident's run, null when none started. */
const LoggedError = z.strictObject({
  id: z.uuid(),
  source: Mount,
  project: ProjectSlug,
  title: z.string().max(300),
  body: z.string().max(4000),
  seen: z.number().int().min(0),
  incidents: z.number().int().min(1),
  firstSeenAt: Instant.nullable(),
  lastSeenAt: Instant.nullable(),
  state: z.enum(['open', 'closed', 'merged']).nullable(),
  run: FeederItemRun.nullable(),
});

/** A page of the kinds of error, how many there are in all, and the log feeders and projects that brought any in, for the filters. */
export const Errors = z.strictObject({
  errors: z.array(LoggedError).max(200),
  count: z.number().int().min(0),
  sources: z.array(Mount).max(200),
  projects: z.array(ProjectSlug).max(1000),
});

/** One card to start a run for: its project's slug, the card's id, key or link, and the mount it comes from when the project has feeders on several. */
export const CardRunInput = z.strictObject({
  projectId: ProjectSlug,
  cardId: z.string().trim().min(1).max(2048),
  mount: Mount.optional(),
});

/** Which filed cards get the full text a new filing carries: those of the short keys given, every filed card when none are; the card to go on after, as an earlier answer named it; and whether only to list what would change. */
export const CardsRetextInput = z.strictObject({
  key: z.array(z.string().trim().min(1).max(100)).min(1).max(500).optional(),
  after: z.string().trim().min(1).max(300).optional(),
  dryRun: z.boolean().optional(),
});

/** What a refresh of filed cards' text did, card by card: each card's id, short key and tracker mount, the length of its text now and of the new text, each when read, what came of it, and the code of a failure; whether it stopped early, at a tracker's rate limit or once its few seconds were up; and the card the next call goes on after, null once every card was looked at. */
export const CardsRetext = z.strictObject({
  dryRun: z.boolean(),
  stopped: z.enum(['rate_limited', 'time']).nullable(),
  after: z.string().max(300).nullable(),
  cards: z
    .array(
      z.strictObject({
        card: z.string().max(300),
        key: z.string().max(100).nullable(),
        tracker: z.string().max(200),
        currentLength: z.number().int().min(0).nullable(),
        newLength: z.number().int().min(0).nullable(),
        outcome: z.enum([
          'refreshed',
          'planned',
          'refreshed_before',
          'same_text',
          'closed',
          'missing',
          'no_run',
          'edited',
          'failed',
        ]),
        code: z.string().max(100).nullable(),
      }),
    )
    .max(10_000),
});

/** What came of asking for a run of one card: the request, and the run it started or found once a worker read the card, with whether it started it; both null while the card waits for a worker. */
export const CardRun = z.strictObject({
  request: Identifier,
  runId: Identifier.nullable(),
  started: z.boolean().nullable(),
});
