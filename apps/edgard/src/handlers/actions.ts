import { authorize, storedAccess, type Action, type Scope } from '@edgar/access';
import { ProjectName, type AccessSection } from '@edgar/configuration';
import type { OutputOf } from '@edgar/contracts';
import {
  err,
  ok,
  problem,
  projectId,
  runId,
  type Feeder,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  parseRow,
  runRow,
  transaction,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import {
  cancelRun,
  cardText,
  createRun,
  notEdgars,
  replaying,
  replaySettings,
  resendOwed,
  retrust,
  writerUnderWay,
  returnRun,
  type LiveAccess,
} from '@edgar/engine';
import { cardWorkflow } from '@edgar/extension-workflows';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { borrowsCheckout } from '../process/sessions';
import { hostEffects } from '../sessions/host';
import { chatTriggerPrefix } from './format';
import { findRun, type RunRecord } from './record';

/** What the action handlers need: the database, and the release their journal events name. */
export interface ActionDependencies {
  readonly database: Database;
  readonly release: string;
}

/** The run an action targets, and the version the person acted on, when the route carries one. */
export interface Target {
  readonly runId: string;
  readonly expectedVersion?: number | undefined;
}

/** An action's write, inside the transaction that holds the run's row; it returns the id of the run whose version the answer shows. */
export type Write = (open: DatabaseTransaction, run: RunRecord) => Promise<Result<string, Problem>>;

/**
 * Runs one action on a run: a hidden run is not found, the action needs the role the access table names in the run's project, and inside one transaction the locked run must still be at the expected version before the write.
 * @param dependencies The database.
 * @param context Who asks.
 * @param target The run and the expected version.
 * @param action The access action.
 * @param write The write.
 * @returns The run's id and version after the write, or the refusal.
 */
export async function act(
  dependencies: ActionDependencies,
  context: HandlerContext,
  target: Target,
  action: Action,
  write: Write,
): Promise<Result<OutputOf<'runsCancel'>, Problem>> {
  const { database } = dependencies;
  const run = await permitted(database, context.scope, target.runId, action);
  if (!run.ok) return run;
  return transaction(database, async (open) => {
    const locked = await lockAt(open, target);
    if (!locked.ok) return locked;
    const written = await write(open, run.value);
    if (!written.ok) return written;
    return ok({
      runId: written.value,
      version: (await versionOf(open, written.value, false)) ?? 0,
    });
  });
}

/**
 * Finds a run the scope may see, and checks the action against the role the scope holds in the run's project.
 * @param database The database.
 * @param scope Who asks.
 * @param id The run.
 * @param action The access action.
 * @returns The run, or the refusal.
 */
async function permitted(
  database: Database,
  scope: Scope,
  id: string,
  action: Action,
): Promise<Result<RunRecord, Problem>> {
  const found = await findRun(database, scope, id);
  if (!found.ok) return found;
  const allowed = authorize(scope, action, ProjectName.parse(found.value.project));
  return allowed.ok ? ok(found.value.run) : allowed;
}

/**
 * Locks a run's row until the transaction ends, and checks it is still at the version the person acted on.
 * @param open The transaction.
 * @param target The run and the expected version.
 * @returns Nothing, or the refusal when the run is gone or has moved on.
 */
async function lockAt(open: DatabaseTransaction, target: Target): Promise<Result<void, Problem>> {
  const locked = await versionOf(open, target.runId, true);
  if (locked === undefined)
    return err(problem(errors, 'error_run_not_found', { run: target.runId }));
  const expected = target.expectedVersion;
  if (expected !== undefined && locked !== expected)
    return err(problem(errors, 'error_run_stale', { run: target.runId, version: locked }));
  return ok(undefined);
}

/**
 * Reads a run's version, its `event_count`.
 * @param open The transaction.
 * @param id The run.
 * @param lock True to lock the row until the transaction ends.
 * @returns The version, or undefined when the run is gone.
 */
async function versionOf(
  open: DatabaseTransaction,
  id: string,
  lock: boolean,
): Promise<number | undefined> {
  const query = open.selectFrom('runs').select('event_count').where('id', '=', id);
  const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
  return row?.event_count;
}

/**
 * Names who acts in the journal: the member's id, or local.
 * @param scope Who asks.
 * @returns The actor.
 */
function actorOf(scope: Scope): { readonly kind: 'member'; readonly id: string } {
  return { kind: 'member', id: scope.key };
}

/**
 * Builds the cancel handler: the engine cancels a run that is not running at once and asks a running one to stop, telling no one when asked to be quiet; a finished run stays as it is.
 * @param dependencies The database and release.
 * @returns The handler.
 */
export function createRunsCancel(dependencies: ActionDependencies): Handler<'runsCancel'> {
  return async (input, context) =>
    act(dependencies, context, input, 'run.cancel', async (open, run) => {
      const id = runId.parse(run.id);
      const cancelled = await cancelRun(
        open,
        id,
        { kind: 'member', id: context.scope.key },
        dependencies.release,
        {
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.quiet === undefined ? {} : { quiet: input.quiet }),
        },
      );
      return cancelled.ok ? ok(id) : cancelled;
    });
}

/**
 * Builds the delete handler: an admin of the run's project deletes a finished run at the version they read, with everything it recorded, its usage included; a run still going, or one that a kept run retries, is refused and kept.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsDelete(dependencies: ActionDependencies): Handler<'runsDelete'> {
  return async (input, context) => {
    const { database } = dependencies;
    const run = await permitted(database, context.scope, input.runId, 'run.delete');
    if (!run.ok) return run;
    return transaction(database, async (open) => {
      const locked = await lockAt(open, input);
      if (!locked.ok) return locked;
      const answer = await sql<{
        deleted: boolean;
        retries: string[];
      }>`SELECT deleted, retries FROM delete_finished_run(${input.runId}::uuid)`.execute(open);
      const { deleted = false, retries = [] } = answer.rows[0] ?? {};
      if (retries.length > 0)
        return err(
          problem(errors, 'error_run_delete_has_retries', {
            run: input.runId,
            retries: retries.join(', '),
          }),
        );
      if (!deleted) return err(problem(errors, 'error_run_not_finished', { run: input.runId }));
      return ok({ runId: input.runId });
    });
  };
}

/**
 * Refuses to start a run again at a stage while a revision of it, or a review that claimed its branch, is unfinished, by the lock and rest test a revision starts under, so two runs never write to one branch.
 * @param open The transaction.
 * @param run The run returned or retried.
 * @param stage The zero-based stage it would start again at.
 * @returns Nothing, or error_run_branch_busy.
 */
async function branchFree(
  open: DatabaseTransaction,
  run: RunRecord,
  stage: number,
): Promise<Result<void, Problem>> {
  const writer = await writerUnderWay(open, runId.parse(run.id), true);
  if (writer === undefined) return ok(undefined);
  const { kind, runId: busy } = writer;
  return err(
    problem(errors, 'error_run_branch_busy', { run: run.id, busy, writer: kind, stage: stage + 1 }),
  );
}

/**
 * Builds the return handler: a run waiting for a person, parked or asking, goes back to the first step of an earlier stage; nothing ships or fails on the way. A run a revision or a review still pushes to is refused, so only one run writes to its branch.
 * @param dependencies The database and release.
 * @returns The handler.
 */
export function createRunsReturn(dependencies: ActionDependencies): Handler<'runsReturn'> {
  return async (input, context) =>
    act(dependencies, context, input, 'run.return', async (open, run) => {
      const id = runId.parse(run.id);
      const free = await branchFree(open, run, input.toStage - 1);
      if (!free.ok) return free;
      const by = context.scope.key;
      const returned = await returnRun(open, {
        runId: id,
        toStage: input.toStage - 1,
        by,
        release: dependencies.release,
      });
      return returned.ok ? ok(id) : returned;
    });
}

/**
 * Reads the input a retry from a stage starts with: the input the stage's first step had last. A stage the run first entered by a jump is refused: its first step there is the jump's target, not the step a retry starts with, so its input would not fit.
 * @param open The transaction.
 * @param run The run retried.
 * @param stage The zero-based stage.
 * @returns The input, or undefined when the run never reached the stage from its start.
 */
async function stageInput(open: DatabaseTransaction, run: RunRecord, stage: number) {
  const entry = await open
    .selectFrom('steps')
    .select(['name', 'seq'])
    .where('run_id', '=', run.id)
    .where('stage', '=', stage)
    .orderBy('seq')
    .limit(1)
    .executeTakeFirst();
  if (entry === undefined) return undefined;
  const before = await open
    .selectFrom('steps')
    .select('jump_to')
    .where('run_id', '=', run.id)
    .where('seq', '=', entry.seq - 1)
    .executeTakeFirst();
  if (before?.jump_to != null) return undefined;
  const row = await open
    .selectFrom('steps')
    .select('input')
    .where('run_id', '=', run.id)
    .where('name', '=', entry.name)
    .orderBy('seq', 'desc')
    .executeTakeFirstOrThrow();
  return { input: row.input };
}

/**
 * Reads the input a retry from a stage starts with, from the run or, when the run is itself a retry from a later stage and so never ran that stage, from the run it retried, and so on up: a run's own input is the input of the first step of the stage it started from, never the workflow's input when that stage is not the first.
 * @param open The transaction.
 * @param run The run retried.
 * @param stage The zero-based stage.
 * @returns The input, or undefined when no run of the chain reached the stage from its start.
 */
async function retryStart(
  open: DatabaseTransaction,
  run: RunRecord,
  stage: number,
): Promise<Result<{ readonly input: JsonValue } | undefined, Problem>> {
  let current = run;
  for (;;) {
    const from = current.retry_from_stage ?? 0;
    if (stage === from) return ok({ input: current.input });
    if (stage > from) return ok(await stageInput(open, current, stage));
    if (current.retry_of === null) return ok(undefined);
    const parent = await open
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', current.retry_of)
      .executeTakeFirst();
    if (parent === undefined) return ok(undefined);
    const parsed = parseRow(runRow, 'runs', parent.id, parent);
    if (!parsed.ok) return parsed;
    current = parsed.value;
  }
}

/** How many retries deep a retry chain is followed, as the slot sweep does. */
const retryDepth = 20;

/**
 * Finds a run of the run's retry chain that has not ended, other than the one this same retry made: under a sandbox that protects the checkout's history, a card.to-pr retry from the checks works in the checkout of the chain's first run, so two at once would share it. The first run's row is locked first, so two retries of one chain decide one after the other.
 * @param open The transaction.
 * @param run The run retried.
 * @param triggerKey The retry's own key, whose run a repeat of the retry finds.
 * @returns The id of the run still going, or undefined.
 */
async function busyRetry(
  open: DatabaseTransaction,
  run: RunRecord,
  triggerKey: string,
): Promise<string | undefined> {
  const root = await sql<{ readonly id: string }>`
    WITH RECURSIVE up (id, retry_of, depth) AS (
      SELECT id, retry_of, 0 FROM runs WHERE id = ${run.id}
      UNION ALL
      SELECT runs.id, runs.retry_of, up.depth + 1 FROM runs JOIN up ON runs.id = up.retry_of
      WHERE up.depth < ${retryDepth}
    )
    SELECT runs.id::text AS id FROM runs
    WHERE runs.id = (SELECT id FROM up ORDER BY depth DESC LIMIT 1)
    FOR UPDATE OF runs`.execute(open);
  const first = root.rows[0]?.id ?? run.id;
  const found = await sql<{ readonly id: string }>`
    WITH RECURSIVE down (id, depth) AS (
      SELECT ${first}::uuid, 0
      UNION ALL
      SELECT runs.id, down.depth + 1 FROM runs JOIN down ON runs.retry_of = down.id
      WHERE down.depth < ${retryDepth}
    )
    SELECT runs.id::text AS id FROM down JOIN runs ON runs.id = down.id
    WHERE runs.status NOT IN ('succeeded', 'failed', 'cancelled')
      AND runs.trigger_key <> ${triggerKey}
    LIMIT 1`.execute(open);
  return found.rows[0]?.id;
}

/**
 * Keeps a retried Chat answer marked as one, so the run list and the Chat facts leave it out as they left out the run it retries.
 * @param run The run retried.
 * @returns The Chat answer prefix, or nothing for any other run.
 */
function retryPrefixOf(run: RunRecord): string {
  return run.trigger_key.startsWith(chatTriggerPrefix) ? chatTriggerPrefix : '';
}

/** What the retry handler needs beyond the database and release: `[access]`, the seed of the grants a retry reads as they stand now, the mounted extensions, which name the extension of each feed's mount, and the feeders of the mounts, by mount id, which tell who has a card now. */
export interface RetryDependencies extends ActionDependencies {
  readonly access: AccessSection;
  readonly mounts: readonly {
    readonly mountId: string;
    readonly definition: { readonly name: string };
  }[];
  readonly feeders: ReadonlyMap<string, { readonly feeder: Feeder }>;
}

/** How long a retry waits for the tracker to tell who has the card. */
const cardReadMilliseconds = 10_000;

/**
 * Refuses a retry of a card run whose card is not Edgar's now, read live through the feeder of the card's mount: it is Edgar's while assigned to Edgar, or held by the person or nobody a run of the same retry chain handed it to.
 * @param open The transaction that holds the run's row.
 * @param feeders The feeders by mount id.
 * @param run The run retried.
 * @param signal Stops the read when the caller goes.
 * @returns Nothing, error_run_card_not_edgars, or the failure of the tracker or of the database.
 */
async function cardStillEdgars(
  open: DatabaseTransaction,
  feeders: RetryDependencies['feeders'],
  run: RunRecord,
  signal: AbortSignal,
): Promise<Result<void, Problem>> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(cardReadMilliseconds)]);
  const taken = await notEdgars(
    open,
    feeders,
    { id: runId.parse(run.id), ticket: run.ticket },
    limited,
  );
  if (!taken.ok) return taken;
  return taken.value
    ? err(problem(errors, 'error_run_card_not_edgars', { run: run.id }))
    : ok(undefined);
}

/**
 * Reads the grants as they stand now, as intake reads them at each pass, and the extension each mount comes from.
 * @param open The transaction.
 * @param dependencies `[access]` and the mounts.
 * @returns What a retry decides trust from.
 */
async function liveAccess(
  open: DatabaseTransaction,
  dependencies: RetryDependencies,
): Promise<LiveAccess> {
  const now = await storedAccess(open, dependencies.access);
  const kinds = dependencies.mounts.map((mount) => [mount.mountId, mount.definition.name] as const);
  return { access: { grants: now.grants, bots: [] }, kinds: new Map(kinds) };
}

/**
 * The deadline a new run of a run gets: now plus the window the run kept, never one a wait or an answer stretched.
 * @param run The run retried or replayed.
 * @returns The deadline.
 */
function deadlineOf(run: RunRecord): Date {
  const window =
    run.deadline_seconds === null
      ? run.deadline_at.getTime() - run.created_at.getTime()
      : run.deadline_seconds * 1000;
  return new Date(Date.now() + window);
}

/**
 * Refuses a retry of a replay to anyone but an Admin of its project: the retry is a replay too, and only an Admin starts one.
 * @param open The transaction.
 * @param scope Who asks.
 * @param run The run retried.
 * @returns Nothing, or the refusal.
 */
async function retryAllowed(
  open: DatabaseTransaction,
  scope: Scope,
  run: RunRecord,
): Promise<Result<void, Problem>> {
  if (!(await replaying(open, runId.parse(run.id)))) return ok(undefined);
  const project = await open
    .selectFrom('projects')
    .select('slug')
    .where('id', '=', run.project_id)
    .executeTakeFirstOrThrow();
  const allowed = authorize(scope, 'run.replay', ProjectName.parse(project.slug));
  return allowed.ok ? ok(undefined) : err(allowed.error);
}

/**
 * Builds the retry handler: a retry of a replay needs an Admin, as a replay does; a retry of a card run whose card is not assigned to Edgar now, and was not handed by a run of the same retry chain to whoever holds it, is refused; a failed or cancelled run starts again as a new run of the same pinned workflow, from its start or from a stage it reached, with a fresh budget and the deadline window the run kept, never one a wait or an answer stretched. Its trust is decided again from its item with the grants as they stand now, so an author an Admin added or removed since counts, and the run of a card Edgar filed takes the card's title and body when a person edited the card after filing; a retry from a later stage whose trust changed is refused, since the stages before ran under the old trust. A run still going or waiting for a person is left alone, so a retry never ships or fails it, and, under a sandbox that protects the checkout's history, a card.to-pr retry from the checks is refused while another run of the same retry chain has not ended, since both would work in one checkout. A run a revision or a review still pushes to is refused, so only one run writes to its branch. A repeat of the same retry finds the run the first made.
 * @param dependencies The database, release, `[access]`, mounts and feeders.
 * @returns The handler.
 */
export function createRunsRetry(dependencies: RetryDependencies): Handler<'runsRetry'> {
  return async (input, context) =>
    act(dependencies, context, input, 'run.retry', async (open, run) => {
      const allowed = await retryAllowed(open, context.scope, run);
      if (!allowed.ok) return allowed;
      if (run.status !== 'failed' && run.status !== 'cancelled')
        return err(problem(errors, 'error_run_not_retryable', { run: run.id, status: run.status }));
      const edgars = await cardStillEdgars(open, dependencies.feeders, run, context.signal);
      if (!edgars.ok) return edgars;
      const stage = (input.fromStage ?? 1) - 1;
      const free = await branchFree(open, run, stage);
      if (!free.ok) return free;
      const started = await retryStart(open, run, stage);
      if (!started.ok) return started;
      const start = started.value;
      if (start === undefined)
        return err(problem(errors, 'error_run_stage_unreached', { run: run.id, stage: stage + 1 }));
      const live = await liveAccess(open, dependencies);
      const decided = await retrust(open, run, start.input, live);
      if (!decided.ok) return decided;
      if (decided.value.changed && stage !== 0)
        return err(problem(errors, 'error_run_trust_changed', { run: run.id, stage: stage + 1 }));
      const text = await cardText(open, decided.value.settings, decided.value.input);
      const member = context.scope.principal;
      const triggerKey = `${retryPrefixOf(run)}retry:${run.id}:${input.expectedVersion}:${stage}`;
      const shared =
        borrowsCheckout(run.workflow, stage) &&
        hostEffects.sandbox?.protectsCheckoutHistory === true;
      const busy = shared ? await busyRetry(open, run, triggerKey) : undefined;
      if (busy !== undefined)
        return err(
          problem(errors, 'error_run_retry_busy', { run: run.id, busy, stage: stage + 1 }),
        );
      const created = await createRun(open, {
        projectId: projectId.parse(run.project_id),
        workflow: { name: run.workflow, fingerprint: run.workflow_fingerprint },
        release: dependencies.release,
        triggerKey,
        title: run.title,
        ticket: run.ticket,
        requestedBy: member.kind === 'member' ? member.member : null,
        budget: run.budget_micro_usd,
        deadline: deadlineOf(run),
        settings: decided.value.settings,
        input: text.input,
        actor: actorOf(context.scope),
        retry: { of: runId.parse(run.id), fromStage: stage },
      });
      return ok(created.runId);
    });
}

/** A full commit id. */
const Commit = z.string().regex(/^[0-9a-f]{40}$/);

/** A card.to-pr state that holds the run's checkout, with the base commit it was made at. */
const Pinned = z.object({ slot: z.object({ base: Commit }) });

/** A run input whose keys a replay keeps as they are when it sets the base. */
const InputObject = z.record(z.string(), z.json());

/**
 * Reads the base commit a run's checkout was made at: its latest slot step's, else the one its own input holds, as for a retry from a later stage.
 * @param open The transaction.
 * @param run The run replayed.
 * @returns The full commit id, or undefined when the run made no checkout.
 */
async function pinnedBase(open: DatabaseTransaction, run: RunRecord): Promise<string | undefined> {
  const slot = await open
    .selectFrom('steps')
    .select('output')
    .where('run_id', '=', run.id)
    .where('name', '=', 'slot')
    .where('output', 'is not', null)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  return (
    Pinned.safeParse(slot?.output).data?.slot.base ?? Pinned.safeParse(run.input).data?.slot.base
  );
}

/**
 * Reads the input a replay starts with: the card the run, or the run it retries, began with, at the base commit the run's checkout was made at, so the replay reads the same tree; a replay that made no checkout yet gives the base it was pinned to.
 * @param open The transaction.
 * @param run The run replayed.
 * @returns The input, error_run_not_replayable when no run of its chain began from the card, or error_run_unpinned when the run made no checkout.
 */
async function replayInput(
  open: DatabaseTransaction,
  run: RunRecord,
): Promise<Result<JsonValue, Problem>> {
  const refused = err(problem(errors, 'error_run_not_replayable', { run: run.id }));
  const started = await retryStart(open, run, 0);
  if (!started.ok) return started;
  const card = InputObject.safeParse(started.value?.input);
  if (!card.success) return refused;
  const base = (await pinnedBase(open, run)) ?? Commit.safeParse(card.data['base']).data;
  if (base === undefined) return err(problem(errors, 'error_run_unpinned', { run: run.id }));
  return ok({ ...card.data, base });
}

/**
 * Builds the replay handler: an Admin runs a card's run again as a new run of the same pinned workflow, on the current code, with a fresh budget, the card's first input and the base commit the run's checkout was made at. The replay writes nothing outward, stays out of the card's family, and ends before the branch; a question ends it as asked. A replay of a replay names the first run in its settings. Each replay is a new run, also on a client's repeat; any run of a card that made its checkout can be replayed, whatever its state.
 * @param dependencies The database and release.
 * @returns The handler.
 */
export function createRunsReplay(dependencies: ActionDependencies): Handler<'runsReplay'> {
  return async (input, context) =>
    act(dependencies, context, input, 'run.replay', async (open, run) => {
      if (run.workflow !== cardWorkflow || run.ticket === null)
        return err(problem(errors, 'error_run_not_replayable', { run: run.id }));
      const start = await replayInput(open, run);
      if (!start.ok) return start;
      const member = context.scope.principal;
      const replayed = runId.parse(run.id);
      const created = await createRun(open, {
        projectId: projectId.parse(run.project_id),
        workflow: { name: run.workflow, fingerprint: run.workflow_fingerprint },
        release: dependencies.release,
        triggerKey: `replay:${run.id}:${crypto.randomUUID()}`,
        title: run.title,
        ticket: run.ticket,
        requestedBy: member.kind === 'member' ? member.member : null,
        budget: run.budget_micro_usd,
        deadline: deadlineOf(run),
        settings: replaySettings(run.settings, replayed),
        input: start.value,
        actor: actorOf(context.scope),
      });
      return ok(created.runId);
    });
}

/**
 * Builds the resend handler: a failed card write-back is owed again under its id and version, so the drain reads the tracker back by the write's operation marker before any send, and a write that landed is settled, never posted twice; one that has not failed is left as it is. The write's run's project decides who may resend it; a write of no run needs a workspace operator.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createWritesResend(dependencies: ActionDependencies): Handler<'writesResend'> {
  return async (input, context) => {
    const missing = err(problem(errors, 'error_write_not_found', { write: input.writeId }));
    const found = await transaction(dependencies.database, async (open) =>
      ok(
        await open
          .selectFrom('owed_writes')
          .leftJoin('runs', 'runs.id', 'owed_writes.run_id')
          .leftJoin('projects', 'projects.id', 'runs.project_id')
          .select(['owed_writes.id', 'owed_writes.run_id', 'projects.slug'])
          .where('owed_writes.id', '=', input.writeId)
          .executeTakeFirst(),
      ),
    );
    if (!found.ok) return found;
    if (found.value === undefined) return missing;
    const { run_id: run, slug } = found.value;
    if (run !== null) {
      const visible = await findRun(dependencies.database, context.scope, run);
      if (!visible.ok) return missing;
    }
    const project = slug === null ? undefined : ProjectName.parse(slug);
    const allowed = authorize(context.scope, 'run.retry', project);
    if (!allowed.ok) return allowed;
    const resent = await transaction(dependencies.database, (open) =>
      resendOwed(open, input.writeId),
    );
    return resent.ok ? ok({ writeId: resent.value.id, status: resent.value.status }) : resent;
  };
}
