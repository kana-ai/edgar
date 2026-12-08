import { gatesFor } from '@edgar/agents';
import {
  announceEnded,
  Announcement,
  cardWorkflow,
  ChangedLines,
  knobsOf,
  type AnswerPorts,
  type CardPorts,
  type ProjectFacts,
  type RevisePorts,
  type ThreadPorts,
} from '@edgar/extension-workflows';
import {
  repositoryForge,
  type AccessSection,
  type Project,
  type WorkspaceFile,
} from '@edgar/configuration';
import {
  defaultReviewLevel,
  err,
  ok,
  problem,
  runId,
  type CallFailure,
  type ReviewLevel,
  type Problem,
  type Result,
  type Retry,
  type RunId,
} from '@edgar/core';
import {
  jsonb,
  transaction,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import {
  claimWriter,
  releaseWriter,
  report,
  tellRequesterEnded,
  enqueueQuestion,
  feedHome,
  namedCard,
  namingOf,
  type CardDestination,
  runFeedOf,
  notReplay,
  owe,
  oweCardMove,
  pullRuns,
  pullSignal,
  PullWatch,
  replaying,
  sendSignal,
  trackerCard,
  type LateAnnounce,
  type LocalContext,
  type StepContext,
} from '@edgar/engine';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { enqueueAsk } from '../process/asks';
import type { Logger } from '../process/logger';
import { repositoryNameOf } from '../process/sessions';

/** What a run's records are read from: the database, the loaded workspace's projects, and the mounted forges by mount id. */
export interface RecordsContext {
  readonly database: Database;
  readonly projects: readonly Project[];
  readonly forges: readonly string[];
  readonly knobs: WorkspaceFile['workflows'];
}

/** The part of a run's settings that names where its write-back goes. */
const RunTracker = z.object({ tracker: z.string().min(1) });

/**
 * Marks a problem as a failed call that was never sent, to retry or not.
 * @param found The problem.
 * @param retry Whether a later attempt can succeed.
 * @returns The failure the engine records.
 */
export function failure(found: Problem, retry: Retry = 'permanent'): Problem & CallFailure {
  return { ...found, retry, progress: 'not_sent' };
}

/**
 * Tells a local step's context, which carries the step's transaction, from a remote or agent step's.
 * @param context The step's context.
 * @returns True when it carries a transaction.
 */
function isLocal(context: StepContext): context is LocalContext {
  return 'transaction' in context;
}

/**
 * Runs a read in a local step's own transaction, so the step holds one connection, or else in a transaction of its own.
 * @param database The worker's database.
 * @param context The step's context.
 * @param read The read.
 * @returns What the read found, or the database failure.
 */
async function reading<T>(
  database: Database,
  context: StepContext,
  read: (open: DatabaseTransaction) => Promise<T>,
): Promise<Result<T, CallFailure>> {
  if (isLocal(context)) return ok(await read(context.transaction));
  return transaction(database, async (open) => ok(await read(open)));
}

/**
 * Reads the input a step of a run was stored with, from its latest iteration.
 * @param database The worker's database.
 * @param context The asking step's context, whose transaction the read joins when it has one.
 * @param run The run whose step is read.
 * @param step The step's name.
 * @returns The stored input, or error_step_input_missing for good.
 */
async function inputOf(
  database: Database,
  context: StepContext,
  run: string,
  step: string,
): Promise<Result<unknown, CallFailure>> {
  const missing = err(failure(problem(errors, 'error_step_input_missing', { run, step })));
  const parsed = runId.safeParse(run);
  if (!parsed.success) return missing;
  const row = await reading(database, context, (open) =>
    open
      .selectFrom('steps')
      .select('input')
      .where('run_id', '=', parsed.data)
      .where('name', '=', step)
      .where('input', 'is not', null)
      .orderBy('iteration', 'desc')
      .orderBy('seq', 'desc')
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  return row.value === undefined ? missing : ok(row.value.input);
}

/** The member a forge account's grant links: their workspace role and the review level they picked. */
interface Linked {
  readonly role: string | null;
  readonly review_level: ReviewLevel | null;
}

/**
 * Reads the member the `[access]` grant that links a GitHub account names by email, while they are in the workspace.
 * shortcut: a grant links a GitHub user id only, the one forge that reviews today; carry the forge beside the id once a second forge links accounts.
 * @param database The worker's database.
 * @param access The `[access]` section.
 * @param context The step's context.
 * @param account The GitHub user id.
 * @returns Their workspace role and review level, undefined when no grant links the account or its member left, or the database failure.
 */
async function linkedOf(
  database: Database,
  access: AccessSection,
  context: StepContext,
  account: string,
): Promise<Result<Linked | undefined, CallFailure>> {
  const grant = access.grants.find((each) => String(each.github_id) === account);
  if (grant === undefined || grant.github_id === undefined) return ok(undefined);
  return reading(database, context, (open) =>
    open
      .selectFrom('members')
      .select(['role', 'review_level'])
      .where('email', '=', grant.email)
      .where('archived_at', 'is', null)
      .executeTakeFirst(),
  );
}

/**
 * Builds the port that tells whether a GitHub account belongs to a workspace Admin: the member the account's grant links, whose workspace role is admin.
 * @param database The worker's database.
 * @param access The `[access]` section.
 * @returns The port; an account no grant links is no Admin's.
 */
export function adminOf(database: Database, access: AccessSection): CardPorts['admin'] {
  return async (context, account) => {
    const member = await linkedOf(database, access, context, account);
    return member.ok ? ok(member.value?.role === 'admin') : member;
  };
}

/**
 * Builds the port that reads the review level of the member a GitHub account's grant links, as they picked it in Settings › Notifications.
 * @param database The worker's database.
 * @param access The `[access]` section.
 * @returns The port; an account no grant links, or a member who picked no level, is at the default level.
 */
export function reviewLevelOf(database: Database, access: AccessSection): CardPorts['reviewLevel'] {
  return async (context, account) => {
    const member = await linkedOf(database, access, context, account);
    return member.ok ? ok(member.value?.review_level ?? defaultReviewLevel) : member;
  };
}

/**
 * Builds the port that reads the input an earlier step of the run was stored with, from its latest iteration.
 * @param database The worker's database.
 * @returns The port.
 */
export function storedOf(database: Database): CardPorts['stored'] {
  return (context, step) => inputOf(database, context, context.runId, step);
}

/**
 * The mount of the feed a run joined as `alias` came from, in SQL: the feed its settings name in the project that owns it, an archived one when no live one is left; null for a run that came from no feed.
 * @param alias The run's alias in the query.
 * @returns The SQL for the mount.
 */
function feedMountOf(alias: string): RawBuilder<string | null> {
  return sql<string | null>`(SELECT feed.extension FROM feeds feed
    WHERE feed.project_id = ${feedHome(alias)} AND feed.name = ${sql.ref(`${alias}.settings`)}->>'feed'
    ORDER BY feed.archived_at DESC NULLS FIRST LIMIT 1)`;
}

/**
 * Builds the port that reads how the run names its cards, as its settings keep it, with the mount of the feed its item came from: the card filed for its item, whether a machine wrote the item, and its tracker.
 * @param database The worker's database.
 * @returns The port.
 */
export function cardNamingOf(database: Database): CardPorts['naming'] {
  return async (context) => {
    const row = await reading(database, context, (open) =>
      open
        .selectFrom('runs as r')
        .select(['r.settings', feedMountOf('r').as('from_mount')])
        .where('r.id', '=', context.runId)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    return ok(namingOf(row.value?.settings, row.value?.from_mount ?? undefined));
  };
}

/**
 * Builds the port that tells whether the run is a replay, in a local step's own transaction or else in one of its own.
 * @param database The worker's database.
 * @returns The port.
 */
export function replayOf(database: Database): CardPorts['replay'] {
  return (context) => reading(database, context, (open) => replaying(open, context.runId));
}

/**
 * Builds the port that reads the input the revised run's `opened` step was stored with, the same read as `storedOf` on another run, with the verdict the run keeps now, from its newest step that holds one, so what a later revision's review left open counts, and `unannounced` while nobody was told of its pull request yet.
 * @param database The worker's database.
 * @returns The port.
 */
export function parentOf(database: Database): RevisePorts['parent'] {
  return async (context, run) => {
    const opened = await inputOf(database, context, run, 'opened');
    if (!opened.ok) return opened;
    const state = opened.value;
    if (typeof state !== 'object' || state === null || Array.isArray(state)) return opened;
    const newest = await reading(database, context, (open) =>
      open
        .selectFrom('steps')
        .select(sql<JsonValue>`input -> 'vetting'`.as('vetting'))
        .where('run_id', '=', runId.parse(run))
        .where(sql<boolean>`input -> 'vetting' is not null`)
        .orderBy('iteration', 'desc')
        .orderBy('seq', 'desc')
        .limit(1)
        .executeTakeFirst(),
    );
    if (!newest.ok) return newest;
    const told = await unannouncedOf(database, context, runId.parse(run));
    if (!told.ok) return told;
    const vetting = newest.value === undefined ? {} : { vetting: newest.value.vetting };
    return ok({ ...state, ...vetting, ...(told.value ? { unannounced: true } : {}) });
  };
}

/**
 * Tells whether nobody was told of a card run's pull request yet: its newest merge wait still asks to hear a person mark it ready, or a state stored after that says it is unannounced; a run from before this was kept was announced when its pull request opened.
 * @param database The worker's database.
 * @param context The step's context.
 * @param run The card run.
 * @returns True while it is unannounced, or the failure.
 */
async function unannouncedOf(
  database: Database,
  context: StepContext,
  run: RunId,
): Promise<Result<boolean, CallFailure>> {
  const row = await reading(database, context, (open) =>
    open
      .selectFrom('steps')
      .select([
        'name',
        sql<JsonValue>`input -> 'announce'`.as('announce'),
        sql<JsonValue>`input -> 'unannounced'`.as('unannounced'),
      ])
      .where('run_id', '=', run)
      .where((where) =>
        where.or([where('name', '=', 'merge'), sql<boolean>`input -> 'unannounced' is not null`]),
      )
      .orderBy('iteration', 'desc')
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  if (row.value === undefined) return ok(false);
  const { name, announce, unannounced } = row.value;
  return ok((name === 'merge' ? announce : unannounced) === true);
}

/**
 * Builds the port that reads the newest state stored with a review by the newest run of a workflow on an item, in the asking run's own project: the input of that run's latest step that holds one.
 * @param database The worker's database.
 * @returns The port; no such run or step reads as undefined.
 */
export function reviewedOf(database: Database): AnswerPorts['reviewed'] {
  return async (context, workflow, item) => {
    const row = await reading(database, context, (open) =>
      open
        .selectFrom('steps')
        .innerJoin('runs', 'runs.id', 'steps.run_id')
        .select('steps.input')
        .where('runs.workflow', '=', workflow)
        .where('runs.ticket', '=', item)
        .where('runs.project_id', '=', (inner) =>
          inner
            .selectFrom('runs as own')
            .select('own.project_id')
            .where('own.id', '=', context.runId),
        )
        .where(sql<boolean>`steps.input -> 'review' is not null`)
        .orderBy('runs.created_at', 'desc')
        .orderBy('steps.iteration', 'desc')
        .orderBy('steps.seq', 'desc')
        .limit(1)
        .executeTakeFirst(),
    );
    return row.ok ? ok(row.value?.input ?? undefined) : row;
  };
}

/**
 * Lists the workspace's other projects with the repository each works on first and every repository it works on, which a change across repositories may also need and a move's proof may name; a project whose first repository has no owner and name is left out, and so is any later repository without one.
 * @param project The run's project.
 * @param projects The workspace's projects.
 * @returns At most 50 other projects, in the workspace's order.
 */
function neighboursOf(project: Project, projects: readonly Project[]): ProjectFacts['neighbours'] {
  return projects
    .filter((other) => other.file.project.name !== project.file.project.name)
    .flatMap((other) => {
      const repositories = other.file.repositories.flatMap((entry) => {
        const parsed = PullWatch.shape.repository.safeParse(repositoryNameOf(entry.url));
        return parsed.success ? [parsed.data] : [];
      });
      const [first] = other.file.repositories;
      const repository = PullWatch.shape.repository.safeParse(
        first === undefined ? '' : repositoryNameOf(first.url),
      );
      return repository.success
        ? [
            {
              project: other.file.project.name,
              repository: repository.data,
              repositories: repositories.slice(0, 20),
            },
          ]
        : [];
    })
    .slice(0, 50);
}

/**
 * Reads a project's stage settings as a run keeps them: each stage's agent, timeout, approval and whether it runs.
 * @param project The project.
 * @returns The settings, by step name.
 */
function stagesOf(project: Project): ProjectFacts['stages'] {
  return Object.fromEntries(
    Object.entries(project.file.stages).map(([stage, settings]) => [
      stage,
      {
        approval: settings.approval,
        enabled: settings.enabled,
        timeoutMinutes: settings.timeout_minutes,
        ...(settings.agent === undefined ? {} : { agent: settings.agent }),
      },
    ]),
  );
}

/**
 * Reads where a project's merged fixes wait to run, as a run keeps it.
 * @param project The project.
 * @returns The releases, or undefined when the project names none.
 */
function releasesOf(project: Project): ProjectFacts['releases'] {
  const releases = project.file.releases;
  if (releases === undefined) return undefined;
  const { mount, service, environment, wait_days: waitDays } = releases;
  return { mount, service, environment, waitDays };
}

/**
 * Reads what the workflow needs of a project: the workspace's other projects, its first repository, the forge mount it names or the only one mounted, whether its commits are signed off, the labels its pull requests get, whether it is private, its protected and never_edit globs, its checks, its stage settings, its card.to-pr knobs over the workspace's and the configuration a plan freezes.
 * shortcut: a repository with no branch is taken as main; add the default branch to the project file when a target needs it.
 * @param project The project.
 * @param context The mounted forges by mount id, the workspace's projects, whose others a change may also need, and edgar.toml's knobs.
 * @returns The facts, or why the project cannot run a card.
 */
function factsOf(project: Project, context: RecordsContext): Result<ProjectFacts, CallFailure> {
  const [first] = project.file.repositories;
  if (first === undefined)
    return err(failure(problem(errors, 'error_repository_unnamed', { url: '' })));
  const name = project.file.project.name;
  const knobs = knobsOf(name, context.knobs, project.file.workflows);
  if (!knobs.ok) return err(failure(knobs.error));
  const mount = repositoryForge(name, first, context.forges);
  if (!mount.ok) return err(failure(mount.error));
  if (mount.value === undefined)
    return err(failure(problem(errors, 'error_forge_unresolved', { count: 0 })));
  const repository = PullWatch.shape.repository.safeParse(repositoryNameOf(first.url));
  if (!repository.success)
    return err(failure(problem(errors, 'error_repository_unnamed', { url: first.url })));
  const checks = project.file.checks.map((check) => ({
    name: check.name,
    run: check.run,
    ...(check.required === false ? { required: false } : {}),
    ...(check.timeout_seconds === undefined ? {} : { timeoutSeconds: check.timeout_seconds }),
    ...(check.paths === undefined || check.paths.length === 0 ? {} : { paths: check.paths }),
    ...(check.cwd === undefined ? {} : { cwd: check.cwd }),
  }));
  const releases = releasesOf(project);
  return ok({
    mount: mount.value,
    repository: repository.data,
    defaultBranch: first.branch ?? 'main',
    checks,
    ci: first.ci ? 'expected' : 'none',
    signOff: first.sign_off,
    labels: first.labels,
    protected: project.file.project.protected,
    neverEdit: project.file.project.never_edit,
    notices: project.file.notices,
    analyze: project.file.project.analyze,
    allowInstalls: project.file.project.allow_installs,
    neighbours: neighboursOf(project, context.projects),
    bugLabels: project.file.project.bug_labels,
    approvals: [...gatesFor(project.file.approvals)].filter(
      (gate) => gate === 'push_branch' || gate === 'open_pr',
    ),
    stages: stagesOf(project),
    knobs: knobs.value,
    private: first.private,
    configuration: { repository: { url: first.url, branch: first.branch ?? null }, checks },
    ...(releases === undefined ? {} : { releases }),
    ...(Object.keys(project.file.extensions).length === 0
      ? {}
      : { extensions: project.file.extensions }),
  });
}

/**
 * Builds the port that reads the run's project as the loaded workspace configures it.
 * shortcut: the workspace loaded when the worker started; a changed project file applies after a restart.
 * @param context The database, the projects and the forge mounts.
 * @returns The port.
 */
export function projectOf(context: RecordsContext): CardPorts['project'] {
  return async (step) => {
    const found = await reading(context.database, step, (open) =>
      open
        .selectFrom('runs')
        .innerJoin('projects', 'projects.id', 'runs.project_id')
        .select('projects.slug')
        .where('runs.id', '=', step.runId)
        .executeTakeFirst(),
    );
    if (!found.ok) return found;
    const project = context.projects.find((entry) => entry.file.project.name === found.value?.slug);
    if (project === undefined)
      return err(failure(problem(errors, 'error_run_not_found', { run: step.runId })));
    return factsOf(project, context);
  };
}

/** The advisory lock key every pull request count takes, so two counts never pass at once. */
const paceLock = 'edgar.cards.pace';

/**
 * Builds the port that counts the pull requests card runs opened across the workspace in the last hour and day, and reads the run's deadline, in the step's own transaction. It counts each succeeded draft step, and each count that let a run through to a draft that has not finished yet, so it counts the pull request that draft is about to open. It holds a transaction lock until the step's outcome commits, so a second count waits for the first and sees the run it let through.
 * shortcut: the count scans the day's succeeded steps by name; add an index on steps (name, finished_at) if the table grows past what one scan before each draft allows.
 * @returns The port.
 */
export function paceOf(): CardPorts['pace'] {
  return async (context) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${paceLock}))`.execute(context.transaction);
    const counts = await context.transaction
      .selectFrom('steps')
      .innerJoin('runs', 'runs.id', 'steps.run_id')
      .select([
        sql<number>`count(*) FILTER (WHERE steps.finished_at > now() - interval '1 hour')::int`.as(
          'hour',
        ),
        sql<number>`count(*)::int`.as('day'),
      ])
      .where('runs.workflow', '=', cardWorkflow)
      .where('steps.status', '=', 'succeeded')
      .where('steps.finished_at', '>', sql<Date>`now() - interval '1 day'`)
      .where((where) =>
        where.or([
          where('steps.name', '=', 'draft'),
          where.and([
            where('steps.name', '=', 'pace'),
            where('steps.jump_to', '=', 'draft'),
            where('runs.status', 'not in', ['succeeded', 'failed', 'cancelled']),
            where.not(
              where.exists(
                where
                  .selectFrom('steps as draft')
                  .select('draft.id')
                  .whereRef('draft.run_id', '=', 'steps.run_id')
                  .whereRef('draft.seq', '>', 'steps.seq')
                  .where('draft.name', '=', 'draft')
                  .where('draft.status', 'in', ['succeeded', 'failed', 'cancelled']),
              ),
            ),
          ]),
        ]),
      )
      .executeTakeFirst();
    const run = await context.transaction
      .selectFrom('runs')
      .select('deadline_at')
      .where('id', '=', context.runId)
      .executeTakeFirst();
    return {
      lastHour: counts?.hour ?? 0,
      lastDay: counts?.day ?? 0,
      deadline: run?.deadline_at ?? new Date(0),
    };
  };
}

/** The fix targets a card a run carries names, none for a card stored before them. */
const Targets = z.object({ targets: z.array(z.string()).optional() });

/** What a run's stored input says of its card: its key, when it has one, its link, and the fix targets of its card and of each other card it carries. */
const RunCard = z.object({
  item: Targets.extend({ url: z.string(), key: z.string().optional() }),
  riders: z.array(Targets).optional(),
});

/** The paths a run's newest plan changes, as a plan bounds them. */
const PlanPaths = z.array(z.string().min(1).max(500)).min(1).max(200);

/** The most fix targets one other card lists, as the triage state bounds them. */
const targetLimit = 100;

/**
 * Lists the fix targets a run fixes: those of its own card, then those of each other card it carries, each once, up to `targetLimit`.
 * @param card The run's stored input.
 * @returns The targets, none when its cards name none.
 */
function targetsOf(card: z.infer<typeof RunCard>): string[] {
  const all = [card.item, ...(card.riders ?? [])].flatMap((each) => each.targets ?? []);
  return [...new Set(all.filter((target) => target.length <= 500))].slice(0, targetLimit);
}

/** The pull request a run opened, by its plan's title and its link, as its newest step that holds one stored it. */
const RunPull = z.strictObject({ title: z.string(), url: z.string() });

/**
 * Matches the runs that can still move, the only ones another run's wait counts: every run but one that ended or parked, so a run waiting on a person or a merge still holds its waiters and a parked one, which never moves on its own, holds none.
 * @param table The runs table or its alias in the query, such as runs or r.
 * @returns The condition.
 */
function moving(table: string): RawBuilder<boolean> {
  return sql<boolean>`${sql.ref(`${table}.status`)} NOT IN ('succeeded', 'failed', 'cancelled', 'parked')`;
}

/**
 * Pairs each project with every other project whose first repository is the same, as two lists of slugs read side by side.
 * @param projects The workspace's projects.
 * @returns The slugs of each project and of the other project that shares its repository.
 */
function sharedOf(projects: readonly Project[]): {
  readonly own: readonly string[];
  readonly other: readonly string[];
} {
  const named = projects.flatMap((project) => {
    const [first] = project.file.repositories;
    if (first === undefined) return [];
    return [{ slug: project.file.project.name, repository: repositoryNameOf(first.url) }];
  });
  const pairs = named.flatMap((left) =>
    named
      .filter((right) => right.slug !== left.slug && right.repository === left.repository)
      .map((right) => [left.slug, right.slug] as const),
  );
  return { own: pairs.map(([left]) => left), other: pairs.map(([, right]) => right) };
}

/**
 * Builds the port that lists the other open cards of the run's project, and of every other project whose first repository is the same, that Edgar has card runs for, newest first, at most 50, in the step's own transaction: each card with an unfinished run that can still move, as `moving` says, and started before this one, by start time and then id, which a card closed upstream would have cancelled, by its run's title and the key and link `namedCard` gives it for text posted where this run's comments go, so a machine finding is named by the card filed for it and never by its own link, and a card that lives on another mount by its title alone, since triage's and the planner's reasons are posted there, with the fix targets of the cards that run carries, the paths its newest plan changes and the pull request it opened, each when it has them.
 * Only an earlier run counts, so of two runs that triage the same ask filed twice, the later one stands down and the earlier one does the work. A replay is never another card's run; a replay itself sees the runs that started before the run it replays, as that run saw them.
 * shortcut: a card whose runs all ended is left out though it may still be open; read the tracker when triage needs those too.
 * @param projects The workspace's projects, whose first repositories tell which other projects work on the same one; none lists only the run's own project.
 * @returns The port.
 */
export function othersOf(projects: readonly Project[] = []): CardPorts['others'] {
  const shared = sharedOf(projects);
  return async (context) => {
    const latest = await sql<{
      readonly title: string;
      readonly input: unknown;
      readonly settings: unknown;
      readonly from_mount: string | null;
      readonly own_settings: unknown;
      readonly pull: unknown;
      readonly paths: unknown;
    }>`
      SELECT title, input, settings, from_mount, own_settings, pull, paths FROM (
        SELECT DISTINCT ON (r.ticket) r.title, r.input, r.settings, r.created_at,
          ${feedMountOf('r')} AS from_mount, own.settings AS own_settings,
          (SELECT jsonb_build_object('title', s.output->'plan'->>'title', 'url', s.output->'pull'->>'url')
            FROM steps s WHERE s.run_id = r.id AND s.output->'pull'->>'url' IS NOT NULL
            ORDER BY s.seq DESC, s.iteration DESC LIMIT 1) AS pull,
          (SELECT s.output->'plan'->'paths' FROM steps s
            WHERE s.run_id = r.id AND jsonb_typeof(s.output->'plan'->'paths') = 'array'
            ORDER BY s.seq DESC, s.iteration DESC LIMIT 1) AS paths
        FROM runs r JOIN runs own ON own.id = ${context.runId}
          LEFT JOIN runs origin ON origin.id = (own.settings->>'replay')::uuid
        WHERE (r.project_id = own.project_id OR EXISTS (
            SELECT 1 FROM unnest(${shared.own}::text[], ${shared.other}::text[]) AS pair(own_slug, other_slug)
              JOIN projects op ON op.slug = pair.own_slug JOIN projects rp ON rp.slug = pair.other_slug
            WHERE op.id = own.project_id AND rp.id = r.project_id))
          AND r.workflow = ${cardWorkflow}
          AND r.ticket IS NOT NULL AND r.ticket IS DISTINCT FROM own.ticket
          AND ${moving('r')} AND ${notReplay('r')}
          AND (r.created_at, r.id) < (coalesce(origin.created_at, own.created_at), coalesce(origin.id, own.id))
        ORDER BY r.ticket, r.created_at DESC
      ) open ORDER BY created_at DESC LIMIT 50`.execute(context.transaction);
    return latest.rows.flatMap((row) => {
      const card = RunCard.safeParse(row.input);
      if (!card.success) return [];
      const pull = RunPull.safeParse(row.pull);
      const paths = PlanPaths.safeParse(row.paths);
      const targets = targetsOf(card.data);
      return [
        {
          title: row.title,
          ...namedOf(row, card.data.item),
          ...(pull.success ? { pull: pull.data } : {}),
          ...(targets.length === 0 ? {} : { targets }),
          ...(paths.success ? { paths: paths.data } : {}),
        },
      ];
    });
  };
}

/**
 * Names another run's card as `namedCard` does for text posted where the asking run's comments go, its tracker, with only the key and the link it may show.
 * @param row The other run's settings and the mount of its feed, and the asking run's own settings.
 * @param item The other run's card, as its input stores it.
 * @returns The key and the link, each when it may be shown.
 */
function namedOf(
  row: {
    readonly settings: unknown;
    readonly from_mount: string | null;
    readonly own_settings: unknown;
  },
  item: { readonly key?: string | undefined; readonly url: string },
): { readonly key?: string; readonly url?: string } {
  const to: CardDestination = { mount: namingOf(row.own_settings, undefined).tracker };
  const { key, url } = namedCard(namingOf(row.settings, row.from_mount ?? undefined), item, to);
  return { ...(key === undefined ? {} : { key }), ...(url === undefined ? {} : { url }) };
}

/** The most pull requests of a card's own runs the family port reads. */
const familyLimit = 100;

/** A pull request of a card's own runs as the family port reads it; a step that stored another shape is left out. */
const FamilyRow = z.object({
  url: z.string().min(1),
  number: z.coerce.number().int().min(1),
  ended: z.boolean(),
  head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable()
    .transform((head) => head ?? undefined),
});

/**
 * Builds the port that lists the pull requests the runs of this run's card opened in its project, from each run's steps that name one, this run's retries and earlier runs included, newest run first, each with whether every run that holds it has ended and the head Edgar last pushed to it, from the newest step of those runs that stores one, in a local step's own transaction or else in one of its own.
 * @param database The worker's database.
 * @returns The port.
 */
export function familyOf(database: Database): CardPorts['family'] {
  return (context) =>
    reading(database, context, async (open) => {
      const rows = await sql<{
        readonly url: string;
        readonly number: string;
        readonly ended: boolean;
        readonly head: string | null;
      }>`
        SELECT p.url, p.number, p.ended,
          (SELECT h.output->>'head' FROM steps h JOIN runs hr ON hr.id = h.run_id
            WHERE h.run_id = ANY(p.runs) AND h.output->>'head' IS NOT NULL
            ORDER BY hr.created_at DESC, h.seq DESC LIMIT 1) AS head
        FROM (
          SELECT s.output->'pull'->>'url' AS url, s.output->'pull'->>'number' AS number,
            bool_and(r.status IN ('succeeded', 'failed', 'cancelled')) AS ended,
            array_agg(DISTINCT r.id) AS runs, max(r.created_at) AS newest
          FROM runs r JOIN runs own ON own.id = ${context.runId}
            JOIN steps s ON s.run_id = r.id
          WHERE r.project_id = own.project_id AND r.workflow = ${cardWorkflow}
            AND r.ticket IS NOT NULL AND r.ticket = own.ticket
            AND s.output->'pull'->>'url' IS NOT NULL
          GROUP BY 1, 2
        ) p
        ORDER BY p.newest DESC, p.url
        LIMIT ${familyLimit}`.execute(open);
      return rows.rows.flatMap((row) => {
        const pull = FamilyRow.safeParse(row);
        return pull.success ? [pull.data] : [];
      });
    });
}

/** The changed lines of a claimed run's latest round, as its step output stores them. */
const ClaimedLines = z.array(ChangedLines);

/** The most claimed runs of one project the claim step reads. */
const claimsLimit = 200;

/**
 * Builds the port that takes the project's branch claim lock for the step's transaction, then lists the open card runs of the project that can still move, as `moving` says, other than this one, never a replay and never one whose pull request merged while it waits for the deploy, that claimed their branch or pushed one, whatever their start, oldest first: each by its title, its card's key and link as `namedCard` gives them for text posted where this run's comments go, the address of its newest pull request and the changed lines of its latest round, which a run stored before they were kept lacks, and lines that cannot be read are logged and read as none. The lock and the read are two statements, so the read sees every claim committed while the lock was awaited.
 * @param logger Hears of stored lines that cannot be read.
 * @returns The port.
 */
export function claimsOf(logger: Logger): CardPorts['claims'] {
  return async (context) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('edgar.branch.claim:' || project_id::text, 0))
      FROM runs WHERE id = ${context.runId}`.execute(context.transaction);
    const claimed = await sql<{
      readonly id: string;
      readonly title: string;
      readonly input: unknown;
      readonly settings: unknown;
      readonly from_mount: string | null;
      readonly own_settings: unknown;
      readonly pull: string | null;
      readonly hunks: unknown;
    }>`
      SELECT r.id, r.title, r.input, r.settings, ${feedMountOf('r')} AS from_mount,
        own.settings AS own_settings,
        (SELECT s.output->'pull'->>'url' FROM steps s
          WHERE s.run_id = r.id AND s.output->'pull'->>'url' IS NOT NULL
          ORDER BY s.seq DESC, s.iteration DESC LIMIT 1) AS pull,
        (SELECT s.output->'rounds'->-1->'hunks' FROM steps s
          WHERE s.run_id = r.id AND jsonb_typeof(s.output->'rounds') = 'array'
          ORDER BY s.seq DESC, s.iteration DESC LIMIT 1) AS hunks
      FROM runs r JOIN runs own ON own.id = ${context.runId}
      WHERE r.project_id = own.project_id AND r.id <> own.id AND r.workflow = ${cardWorkflow}
        AND ${moving('r')} AND ${notReplay('r')}
        AND EXISTS (SELECT 1 FROM steps s WHERE s.run_id = r.id
          AND (s.output->'claimed' = 'true'::jsonb OR jsonb_typeof(s.output->'branch') = 'string'))
        AND NOT EXISTS (SELECT 1 FROM steps s WHERE s.run_id = r.id AND s.name IN ('merge', 'held')
          AND s.status = 'succeeded' AND s.output->>'state' = 'merged')
      ORDER BY r.created_at, r.id LIMIT ${claimsLimit}`.execute(context.transaction);
    return claimed.rows.map((row) => {
      const hunks = ClaimedLines.safeParse(row.hunks);
      if (!hunks.success && row.hunks !== null)
        logger.log('warn', 'claimed lines unreadable', {
          run: row.id,
          code: hunks.error.issues[0]?.code,
        });
      const card = RunCard.safeParse(row.input);
      return {
        title: row.title,
        ...(card.success ? namedOf(row, card.data.item) : {}),
        ...(row.pull === null ? {} : { pull: row.pull }),
        hunks: hunks.success ? hunks.data : [],
      };
    });
  };
}

/**
 * Builds the port that records the question the run's next person wait shows, in the step's own transaction, so it lands with the step or not at all.
 * @returns The port.
 */
export function askOf(): CardPorts['ask'] {
  return async (context, question) => {
    await context.transaction
      .insertInto('questions')
      .values({
        run_id: context.runId,
        wait_step: question.waitStep,
        prompt: question.prompt,
        options: jsonb(question.options.map(({ optionId, label }) => ({ optionId, label }))),
        recommendation: question.recommendation ?? null,
      })
      .execute();
  };
}

/**
 * Builds the port that answers the run's next person wait with Edgar's own decision: the wait's signal, kept once per question in the step's own transaction, which the wait takes the moment it starts, as it takes a person's answer.
 * @returns The port.
 */
export function decideOf(): CardPorts['decide'] {
  return async (context, decided) => {
    const run = await context.transaction
      .selectFrom('runs')
      .select('release')
      .where('id', '=', context.runId)
      .executeTakeFirstOrThrow();
    const sent = await sendSignal(context.transaction, {
      runId: context.runId,
      name: decided.waitStep,
      dedupeKey: `edgar:${decided.waitStep}:${decided.count}`,
      payload: { answer: decided.optionId },
      sender: { kind: 'engine', id: 'decide' },
      release: run.release,
    });
    if (!sent.ok)
      throw new Error('the decision could not be kept on its own run', { cause: sent.error });
  };
}

/**
 * Finds the run that opened a pull request, as a push to it is handed over: the newest unfinished card run in the sender's project holding it, the sender aside.
 * @param context The step's context.
 * @param url The pull request's link.
 * @returns The sender's project and release, and the run, absent for a pull request no such run holds.
 */
async function openerOf(context: LocalContext, url: string) {
  return openerIn(context.transaction, context.runId, url);
}

/**
 * Finds the run that opened a pull request within a transaction: the newest unfinished card run in the sender's project holding it, the sender aside.
 * @param open The transaction.
 * @param sender The asking run.
 * @param url The pull request's link.
 * @returns The sender's project and release, and the run, absent for a pull request no such run holds.
 */
async function openerIn(open: DatabaseTransaction, sender: string, url: string) {
  const from = await open
    .selectFrom('runs')
    .select(['project_id', 'release'])
    .where('id', '=', sender)
    .executeTakeFirstOrThrow();
  const found = await pullRuns(open, from.project_id, url)
    .select('runs.id')
    .where('runs.workflow', '=', cardWorkflow)
    .where('runs.id', '!=', sender)
    .limit(1)
    .executeTakeFirst();
  return { sender: from, target: found === undefined ? undefined : runId.parse(found.id) };
}

/**
 * Builds the port that tells whether an unfinished card run holds a pull request and will take its pictures, read in the step's own transaction when it has one: a parked run, whose outcome is unknown, does not.
 * @param database The worker's database.
 * @returns The port.
 */
export function pullHeldOf(database: Database): CardPorts['pullHeld'] {
  return (context, url) =>
    reading(database, context, async (open) => {
      const { target } = await openerIn(open, context.runId, url);
      if (target === undefined) return false;
      const run = await open
        .selectFrom('runs')
        .select('status')
        .where('id', '=', target)
        .executeTakeFirst();
      return run !== undefined && run.status !== 'parked';
    });
}

/**
 * Builds the port that claims a pull request's branch for a review's push: free when no unfinished card run holds the pull request, such as a person's; otherwise claimed, or what keeps the push off, by the engine's own lock and rest test, the one a revision starts under.
 * @returns The port.
 */
export function claimWriterOf(): CardPorts['claimWriter'] {
  return async (context, url) => {
    const { sender, target } = await openerOf(context, url);
    if (target === undefined) return 'free';
    const blocker = await claimWriter(context.transaction, target, context.runId, sender.release);
    return blocker === undefined ? 'claimed' : blocker.kind;
  };
}

/**
 * Builds the port that releases the claims a review holds on a pull request's branch, in the step's own transaction.
 * @returns The port.
 */
export function releaseWriterOf(): CardPorts['releaseWriter'] {
  return (context) => releaseWriter(context.transaction, context.runId);
}

/**
 * Builds the port that hands a push to a pull request, from a revision or a review, to the run that opened it: the newest unfinished card run in the sender's project holding that pull request, found as the comment intake finds the run a comment revises, gets the merge wait's signal, kept once per pushed head in the step's own transaction, which the wait takes as it takes the forge's word; a run on a release that cannot read it refuses it and goes on waiting, and a pull request no such run holds, such as a person's, hears nothing.
 * @returns The port.
 */
export function handOverOf(): CardPorts['handOver'] {
  return async (context, pushed) => {
    const { sender, target } = await openerOf(context, pushed.url);
    if (target === undefined) return;
    const sent = await sendSignal(context.transaction, {
      runId: target,
      name: pullSignal,
      dedupeKey: `${pushed.number}:pushed:${pushed.head}`,
      payload: pushed,
      sender: { kind: 'engine', id: 'hand-over' },
      release: sender.release,
    });
    if (!sent.ok)
      throw new Error('the push could not be handed to the run that opened the pull request', {
        cause: sent.error,
      });
  };
}

/**
 * Builds the port that queues a notice for people in the step's own transaction, keyed by run so a replayed step queues it once, where the engine's reporting table routes it; a ready notice comes inside an announcement, and one with no first words queues nothing; a later question of the run goes into the thread its first opened.
 * @returns The port.
 */
export function notifyOf(): CardPorts['notify'] {
  return async (context, sent, key) => {
    const notice = sent instanceof Announcement ? sent.words?.notice : sent;
    if (notice === undefined) return;
    const queued = { runId: context.runId, dedupeKey: `${context.runId}:${key}` };
    if (notice.kind === 'question')
      return enqueueQuestion(context.transaction, { ...queued, notice });
    await report(context.transaction, { ...queued, notice });
  };
}

/**
 * Builds the port that tells whether a ready notice of a run's pull request was queued, in the step's own transaction, by the dedupe key `notifyOf` gave it; a notice an older release queued for a draft tells nobody it is ready, so it does not count.
 * @returns The port.
 */
export function toldReadyOf(): CardPorts['toldReady'] {
  return async (context) => {
    const row = await context.transaction
      .selectFrom('outbox')
      .select('id')
      .where('run_id', '=', context.runId)
      .where('dedupe_key', '=', `${context.runId}:pulls_ready`)
      .where(sql<boolean>`payload ->> 'draft' is distinct from 'true'`)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  };
}

/**
 * Builds what the pull watch calls once a person marks ready the draft of a card run that ended with nobody told of it: the run's newest stored state announces it, in the watch's transaction, as `announceEnded` says.
 * @param partsNow Reads how the other members of a change across repositories stand.
 * @returns The announcement.
 */
export function lateAnnounceOf(partsNow: CardPorts['partsNow']): LateAnnounce {
  const ports = {
    owe: oweOf(),
    notify: notifyOf(),
    now: () => new Date(),
    partsNow,
  };
  return async (open, run, pull) => {
    const row = await open
      .selectFrom('steps')
      .select('input')
      .where('run_id', '=', run)
      .where(sql<boolean>`input ? 'unannounced'`)
      .orderBy('iteration', 'desc')
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    await announceEnded(ports, { runId: run, step: 'ended', transaction: open }, row?.input, pull);
  };
}

/**
 * Builds the port that tells the person who asked for a run, in the step's own transaction, that it stopped before its work was done and why.
 * @returns The port.
 */
export function unfinishedOf(): CardPorts['unfinished'] {
  return async (context, reason) =>
    tellRequesterEnded(context.transaction, context.runId, 'unfinished', { text: reason });
}

/**
 * Builds the port that owes a tracker write in the step's own transaction, to the tracker the run's feed names, on the card Edgar filed there for the run when it filed one, or for a write to the source, to the mount of the feed the run came from, whatever its tracker; a run whose feed writes back nowhere, or that came from no feed, owes nothing there. A status names a stage, or a move that also hands the card over, and owes as oweMove does. The engine derives the write's operation id from its row and version, so the flow's own id and time are not kept.
 * @returns The port.
 */
export function oweOf(): CardPorts['owe'] {
  return async (context, write, to) => {
    const open = context.transaction;
    const run = await open
      .selectFrom('runs')
      .select(['settings', 'project_id'])
      .where('id', '=', context.runId)
      .executeTakeFirst();
    const settings = RunTracker.safeParse(run?.settings);
    if (run === undefined || !settings.success) return;
    if (to === 'source' && write.slot === 'status')
      return oweCardMove(open, context.runId, write.target, write.desired);
    const source = to === 'source' ? await runFeedOf(open, run) : undefined;
    const card =
      to === 'source'
        ? source === undefined
          ? undefined
          : { extension: source.extension, target: write.target }
        : trackerCard(run.settings, write.target);
    if (card === undefined || card.extension === 'none') return;
    await owe(open, { ...card, slot: write.slot, desired: write.desired, runId: context.runId });
  };
}

/** The mount a chat message from the web app names: its answer stays on the run, with no tracker to write to. */
const chatMount = 'ui';

/**
 * Builds the port that owes a reply in a comment's thread, in the step's own transaction: one comment on the comment's own item and mount, under the comment it answers; a key owed again keeps one comment with the newer text.
 * @returns The port.
 * A chat message owes nothing, as Chat reads the answer from the run, except an ask heard on a chat channel, whose answer is owed there.
 */
export function commentOf(): ThreadPorts['comment'] {
  return async (context, reply) => {
    if (reply.item.mount === chatMount) {
      await enqueueAsk(context.transaction, context.runId, reply);
      return;
    }
    await owe(context.transaction, {
      extension: reply.item.mount,
      target: reply.item.upstreamId,
      slot: `comment:${reply.key}`,
      desired: reply.text,
      runId: context.runId,
      parentId: reply.parentId,
    });
  };
}
