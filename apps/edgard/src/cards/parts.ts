import type { CardPorts, PartPull } from '@edgar/extension-workflows';
import type { Project } from '@edgar/configuration';
import { err, memberId, microUsd, ok, problem, projectId, runId, type RunId } from '@edgar/core';
import { transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import {
  attemptsOf,
  createRun,
  partEndedSignal,
  PullWatch,
  sendSignal,
  shareCard,
} from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { repositoryNameOf } from '../process/sessions';
import { failure } from './records';

/** The pull request a draft step stored. */
const DraftPull = z.object({ pull: z.object({ url: z.string().min(1) }) });

/** Where a run's drafted pull request is, as its draft step's output keeps it: its number and the forge mount of its project. */
const DraftWhere = z.object({
  pull: z.object({ number: PullWatch.shape.number }),
  project: z.object({ mount: PullWatch.shape.mount }),
});

/** The part of a run's input that names the run that planned its change. */
const PartInput = z.object({ part: z.object({ of: runId }) });

/** The trigger key of the run of one part of a change. */
const partKey = (run: string, project: string) => `part:${run}:${project}`;

/** The most characters of why a part ended that a signal and a list keep. */
const reasonLimit = 2000;

/** How a member of a change stands, as its signal keeps it: ended declined, covered, failed, with what a person can do, closed or merged, or its pull request ready. */
const PartEnded = z.strictObject({
  project: z.string().min(1),
  ending: z.enum(['declined', 'covered', 'failed', 'closed', 'merged', 'ready']),
  reason: z.string().max(reasonLimit),
  fix: z.string().max(reasonLimit).exactOptional(),
  followed: z.literal(true).exactOptional(),
});

/** The message a failed run's stored failure holds, and what a person can do about it. */
const FailureMessage = z.object({
  message: z.string().min(1),
  fix: z.string().min(1).optional(),
});

/**
 * Builds the ports of a change across repositories: start a part's run, list the other runs of the change, in a transaction of its own or the step's, tell the planning run how a part ended, and hear those endings.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The ports.
 */
export function partPortsOf(
  database: Database,
  projects: readonly Project[],
): Pick<CardPorts, 'startPart' | 'parts' | 'partsNow' | 'endPart' | 'hearParts'> {
  return {
    startPart: startPartOf(),
    parts: partsOf(database, projects),
    partsNow: partsNowOf(projects),
    endPart: endPartOf(),
    hearParts: hearPartsOf(),
  };
}

/**
 * Builds the port that starts the run of one part of a change across repositories: a run of the same workflow, card, title, budget, deadline and settings as the run that planned it, in the part's project, once per part; while a pause lets the card start, the part's run may start too.
 * @returns The port.
 */
export function startPartOf(): CardPorts['startPart'] {
  return async (context, part) => {
    const open = context.transaction;
    const parent = await open
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', context.runId)
      .executeTakeFirstOrThrow();
    const project = await open
      .selectFrom('projects')
      .select('id')
      .where('slug', '=', part.project)
      .executeTakeFirst();
    if (project === undefined)
      return err(
        failure(
          problem(errors, 'error_part_project_unknown', {
            run: context.runId,
            project: part.project,
          }),
        ),
      );
    const started = await createRun(open, {
      projectId: projectId.parse(project.id),
      workflow: { name: parent.workflow, fingerprint: parent.workflow_fingerprint },
      release: parent.release,
      triggerKey: partKey(parent.id, part.project),
      title: parent.title,
      ticket: parent.ticket,
      requestedBy: parent.requested_by === null ? null : memberId.parse(parent.requested_by),
      budget: microUsd.parse(parent.budget_micro_usd),
      deadline: parent.deadline_at,
      settings: parent.settings,
      input: part.input,
      actor: { kind: 'engine', id: 'parts' },
    });
    if (started.created && parent.ticket !== null)
      await shareCard(
        open,
        { project: parent.project_id, ticket: parent.ticket },
        project.id,
        started.runId,
      );
    return ok(undefined);
  };
}

/**
 * Finds the first attempt of a run, the one every retry of it goes back to, which keeps the endings of its change's parts.
 * @param open The transaction.
 * @param run The run.
 * @returns The first attempt.
 */
async function firstOf(open: DatabaseTransaction, run: RunId): Promise<RunId> {
  return (await attemptsOf(open, run)).at(-1) ?? run;
}

/**
 * Lists the first attempt of every member of a change across repositories: the run that planned it and each part's run.
 * @param open The transaction.
 * @param root The first attempt of the run that planned the change.
 * @returns The members' first attempts, none past the run that planned it for a change in one repository.
 */
async function membersOf(open: DatabaseTransaction, root: RunId): Promise<RunId[]> {
  const rows = await sql<{ id: string }>`
    WITH RECURSIVE planner (id, depth) AS (
      SELECT id, 0 FROM runs WHERE id = ${root}
      UNION ALL
      SELECT r.id, p.depth + 1 FROM runs r JOIN planner p ON r.retry_of = p.id WHERE p.depth < 50
    )
    SELECT ${root}::uuid AS id
    UNION
    SELECT r.id FROM runs r JOIN planner p ON starts_with(r.trigger_key, 'part:' || p.id || ':')`.execute(
    open,
  );
  return rows.rows.map((row) => runId.parse(row.id));
}

/**
 * Builds the port that tells the other members of this run's change how this run stands, a signal kept on each member's first attempt, in the step's own transaction, which wakes nothing, so a retry of a member hears it too: a decline or a cover goes to every member, the run that planned the change and each part's run, since each judges again whether its own slice is needed; anything else a part tells only the run that planned the change, which alone speaks for the card, and that run tells every part. Each ending of a run is kept once, a ready pull request once on its own key; a run in no change tells nobody.
 * @returns The port.
 */
export function endPartOf(): CardPorts['endPart'] {
  return async (context, ended) => {
    const open = context.transaction;
    const own = await open
      .selectFrom('runs')
      .innerJoin('projects', 'projects.id', 'runs.project_id')
      .select(['runs.input', 'runs.release', 'projects.slug'])
      .where('runs.id', '=', context.runId)
      .executeTakeFirstOrThrow();
    const self = await firstOf(open, context.runId);
    const root = await firstOf(open, PartInput.safeParse(own.input).data?.part.of ?? self);
    const payload = {
      project: own.slug,
      ending: ended.ending,
      reason: ended.reason.slice(0, reasonLimit),
      ...(ended.fix === undefined ? {} : { fix: ended.fix.slice(0, reasonLimit) }),
      ...(ended.followed === true ? { followed: true } : {}),
    };
    const everyone = ended.ending === 'declined' || ended.ending === 'covered' || self === root;
    for (const member of await membersOf(open, root)) {
      if (member === self || (!everyone && member !== root)) continue;
      const sent = await sendSignal(open, {
        runId: member,
        name: partEndedSignal,
        dedupeKey:
          ended.ending === 'ready' ? `${context.runId}:ready:${ended.head ?? ''}` : context.runId,
        payload,
        sender: { kind: 'engine', id: 'parts' },
        release: own.release,
      });
      if (!sent.ok)
        throw new Error("the run's ending could not be kept on another member of its change", {
          cause: sent.error,
        });
    }
  };
}

/**
 * Builds the port that takes the endings the other members of this run's change told it, or told the first attempt it retries, and no step took yet, each with the run that ended, and answers only those kept since this run started, so a retry never acts on what its earlier attempts caused or were already told, oldest first, in the step's own transaction, marking each taken so it is heard once; an ending that cannot be read is taken and skipped.
 * @returns The port.
 */
export function hearPartsOf(): CardPorts['hearParts'] {
  return async (context) => {
    const open = context.transaction;
    const started = await open
      .selectFrom('runs')
      .select('created_at')
      .where('id', '=', context.runId)
      .executeTakeFirstOrThrow();
    const rows = await open
      .updateTable('signals')
      .set({ status: 'taken' })
      .where('run_id', '=', await firstOf(open, context.runId))
      .where('name', '=', partEndedSignal)
      .where('status', '=', 'kept')
      .returning(['payload', 'created_at', 'id', 'dedupe_key'])
      .execute();
    return rows
      .filter((row) => row.created_at >= started.created_at)
      .toSorted(
        (left, right) =>
          left.created_at.getTime() - right.created_at.getTime() || left.id.localeCompare(right.id),
      )
      .flatMap((row) => {
        const ended = PartEnded.safeParse(row.payload).data;
        return ended === undefined ? [] : [{ run: row.dedupe_key, ...ended }];
      });
  };
}

/**
 * Builds the port that lists the other runs of a run's change in a transaction of its own, as `partsIn` reads them.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The port.
 */
export function partsOf(database: Database, projects: readonly Project[]): CardPorts['parts'] {
  return async (context) =>
    transaction(database, async (open) => ok(await partsIn(open, projects, context.runId)));
}

/**
 * Builds the port that lists the other runs of a run's change in the step's own transaction, as `partsIn` reads them.
 * @param projects The workspace's projects.
 * @returns The port.
 */
export function partsNowOf(projects: readonly Project[]): CardPorts['partsNow'] {
  return async (context) => partsIn(context.transaction, projects, context.runId);
}

/** One run of a change across repositories, as the list of parts reads it: the newest attempt of each part, or of the run that planned the change. */
interface PartRow {
  readonly slug: string;
  readonly status: string;
  readonly failure: unknown;
  readonly draft: unknown;
  readonly ended: unknown;
  readonly ready: boolean;
}

/**
 * Lists the other runs of a run's change by repository: the run that planned the change and each part's run, the newest run in each project, so a part retried after it ended is judged by its retry, and a part a retry of the run that planned the change started again stands in for the one an earlier attempt started, by the repository of its project, with the address, number and forge mount that attempt's latest draft step stored, how it ended without one, as its signal or its failure says, and whether it told this run its pull request is ready; the run's own attempts are left out.
 * shortcut: the part runs are found by trigger key across projects, with no index on that alone; add one if the runs table grows past a scan per ready step.
 * @param open The transaction.
 * @param projects The workspace's projects.
 * @param run The run.
 * @returns The other runs.
 */
async function partsIn(
  open: DatabaseTransaction,
  projects: readonly Project[],
  run: RunId,
): Promise<PartPull[]> {
  const own = await open
    .selectFrom('runs')
    .select('input')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const root = await firstOf(open, PartInput.safeParse(own.input).data?.part.of ?? run);
  const self = await firstOf(open, run);
  const rows = await sql<PartRow>`
    WITH RECURSIVE planner (id, depth) AS (
      SELECT id, 0 FROM runs WHERE id = ${root}
      UNION ALL
      SELECT r.id, p.depth + 1 FROM runs r JOIN planner p ON r.retry_of = p.id WHERE p.depth < 50
    ), members (id, family, depth) AS (
      SELECT id, id, 0 FROM runs WHERE id = ${root}
      UNION ALL
      SELECT r.id, r.id, 0 FROM runs r JOIN planner p ON starts_with(r.trigger_key, 'part:' || p.id || ':')
      UNION ALL
      SELECT r.id, m.family, m.depth + 1 FROM runs r JOIN members m ON r.retry_of = m.id WHERE m.depth < 50
    )
    SELECT DISTINCT ON (runs.project_id) projects.slug, runs.status, runs.failure,
      (SELECT s.output FROM steps s WHERE s.run_id = runs.id AND s.name = 'draft' AND s.output IS NOT NULL ORDER BY s.seq DESC LIMIT 1) AS draft,
      (SELECT g.payload FROM signals g WHERE g.run_id = ${self} AND g.name = ${partEndedSignal} AND g.status <> 'refused' AND g.dedupe_key = runs.id::text LIMIT 1) AS ended,
      EXISTS (SELECT 1 FROM signals g WHERE g.run_id = ${self} AND g.name = ${partEndedSignal} AND g.status <> 'refused' AND starts_with(g.dedupe_key, runs.id::text || ':ready:')) AS ready
    FROM members m
    JOIN runs ON runs.id = m.id
    JOIN projects ON projects.id = runs.project_id
    WHERE m.family NOT IN (SELECT family FROM members WHERE id = ${run})
    ORDER BY runs.project_id, runs.created_at DESC, runs.id DESC`.execute(open);
  return rows.rows
    .flatMap((row) => pullOf(projects, row))
    .toSorted((left, right) => left.repository.localeCompare(right.repository));
}
/**
 * Reads how a run ended: declined, covered, failed, closed or merged, as its signal says, or failed, with its failure's message and fix.
 * @param row The run's state, stored failure and kept signal.
 * @returns The ending, or null for a run that has not ended so.
 */
function endingOf(row: {
  readonly status: string;
  readonly failure: unknown;
  readonly ended: unknown;
}): PartPull['ending'] {
  const ended = PartEnded.safeParse(row.ended);
  if (ended.success && ended.data.ending !== 'ready') {
    const { ending, reason, fix } = ended.data;
    return { ending, reason, ...(fix === undefined ? {} : { fix }) };
  }
  if (row.status !== 'failed') return null;
  const failure = FailureMessage.safeParse(row.failure).data;
  const reason = (failure?.message ?? 'The run failed.').slice(0, reasonLimit);
  const fix = failure?.fix?.slice(0, reasonLimit);
  return { ending: 'failed', reason, ...(fix === undefined ? {} : { fix }) };
}

/**
 * Pairs a run's project repository with the pull request its draft step stored, and how it ended without one.
 * @param projects The workspace's projects.
 * @param row The run's project, draft step output, state, stored failure and kept signal.
 * @returns The part, or nothing when the run has neither yet or its project is gone.
 */
function pullOf(
  projects: readonly Project[],
  row: {
    readonly slug: string;
    readonly draft: unknown;
    readonly status: string;
    readonly failure: unknown;
    readonly ended: unknown;
    readonly ready: boolean;
  },
): PartPull[] {
  const first = projects.find((project) => project.file.project.name === row.slug)?.file
    .repositories[0];
  const repository = PullWatch.shape.repository.safeParse(
    first === undefined ? '' : repositoryNameOf(first.url),
  );
  const url = DraftPull.safeParse(row.draft).data?.pull.url ?? null;
  const ending = endingOf(row);
  if (!repository.success || (url === null && ending === null)) return [];
  const where = DraftWhere.safeParse(row.draft).data;
  return [
    {
      repository: repository.data,
      url,
      ending,
      ...(where === undefined ? {} : { number: where.pull.number, mount: where.project.mount }),
      ...(row.ready ? { ready: true as const } : {}),
    },
  ];
}
