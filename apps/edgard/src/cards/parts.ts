import type { CardPorts, PartPull } from '@edgar/extension-workflows';
import type { Project } from '@edgar/configuration';
import { err, memberId, microUsd, ok, problem, projectId, runId } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { createRun, PullWatch, sendSignal, shareCard } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { repositoryNameOf } from '../process/sessions';
import { failure } from './records';

/** The pull request a draft step stored. */
const DraftPull = z.object({ pull: z.object({ url: z.string().min(1) }) });

/** The part of a run's input that names the run that planned its change. */
const PartInput = z.object({ part: z.object({ of: runId }) });

/** The trigger key of the run of one part of a change. */
const partKey = (run: string, project: string) => `part:${run}:${project}`;

/** The signal a part's run keeps on the run that planned its change when it ends declined or covered, once per part; no wait takes it, so the planning run hears it at its next step boundary, and the list of parts reads it. */
const partEndedSignal = 'part.ended';

/** The most characters of why a part ended that a signal and a list keep. */
const reasonLimit = 2000;

/** How a part ended, as its signal keeps it. */
const PartEnded = z.strictObject({
  project: z.string().min(1),
  ending: z.enum(['declined', 'covered']),
  reason: z.string().max(reasonLimit),
});

/** The message a failed run's stored failure holds. */
const FailureMessage = z.object({ message: z.string().min(1) });

/**
 * Builds the ports of a change across repositories: start a part's run, list the other runs of the change, tell the planning run how a part ended, and hear those endings.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The ports.
 */
export function partPortsOf(
  database: Database,
  projects: readonly Project[],
): Pick<CardPorts, 'startPart' | 'parts' | 'endPart' | 'hearParts'> {
  return {
    startPart: startPartOf(),
    parts: partsOf(database, projects),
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
 * Builds the port that tells the run that planned this run's change how this part ended: a signal kept once per part on that run, in the step's own transaction, which wakes nothing; a run that is no part tells nobody.
 * @returns The port.
 */
export function endPartOf(): CardPorts['endPart'] {
  return async (context, ended) => {
    const own = await context.transaction
      .selectFrom('runs')
      .innerJoin('projects', 'projects.id', 'runs.project_id')
      .select(['runs.input', 'runs.release', 'projects.slug'])
      .where('runs.id', '=', context.runId)
      .executeTakeFirstOrThrow();
    const parent = PartInput.safeParse(own.input).data?.part.of;
    if (parent === undefined) return;
    const sent = await sendSignal(context.transaction, {
      runId: parent,
      name: partEndedSignal,
      dedupeKey: context.runId,
      payload: {
        project: own.slug,
        ending: ended.ending,
        reason: ended.reason.slice(0, reasonLimit),
      },
      sender: { kind: 'engine', id: 'parts' },
      release: own.release,
    });
    if (!sent.ok)
      throw new Error("the part's ending could not be kept on the run that planned it", {
        cause: sent.error,
      });
  };
}

/**
 * Builds the port that takes the endings this run's parts told it and it has not heard yet, oldest first, in the step's own transaction, marking each taken so it is heard once; an ending that cannot be read is taken and skipped.
 * @returns The port.
 */
export function hearPartsOf(): CardPorts['hearParts'] {
  return async (context) => {
    const rows = await context.transaction
      .updateTable('signals')
      .set({ status: 'taken' })
      .where('run_id', '=', context.runId)
      .where('name', '=', partEndedSignal)
      .where('status', '=', 'kept')
      .returning(['payload', 'created_at', 'id'])
      .execute();
    return rows
      .toSorted(
        (left, right) =>
          left.created_at.getTime() - right.created_at.getTime() || left.id.localeCompare(right.id),
      )
      .flatMap((row) => PartEnded.safeParse(row.payload).data ?? []);
  };
}

/**
 * Builds the port that lists the other runs of a run's change: the run that planned the change and each part's run, by the repository of its project, with the address its latest draft step stored and how it ended without one, as its signal or its failure says.
 * shortcut: the part runs are found by trigger key across projects, with no index on that alone; add one if the runs table grows past a scan per ready step.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The port.
 */
export function partsOf(database: Database, projects: readonly Project[]): CardPorts['parts'] {
  return async (context) =>
    transaction(database, async (open) => {
      const own = await open
        .selectFrom('runs')
        .select('input')
        .where('id', '=', context.runId)
        .executeTakeFirstOrThrow();
      const root = PartInput.safeParse(own.input).data?.part.of ?? context.runId;
      const rows = await open
        .selectFrom('runs')
        .innerJoin('projects', 'projects.id', 'runs.project_id')
        .select(['projects.slug', 'runs.status', 'runs.failure'])
        .select((select) => [
          select
            .selectFrom('steps')
            .select('steps.output')
            .whereRef('steps.run_id', '=', 'runs.id')
            .where('steps.name', '=', 'draft')
            .where('steps.output', 'is not', null)
            .orderBy('steps.seq', 'desc')
            .limit(1)
            .as('draft'),
          select
            .selectFrom('signals')
            .select('signals.payload')
            .where('signals.run_id', '=', root)
            .where('signals.name', '=', partEndedSignal)
            .where('signals.status', '<>', 'refused')
            .where(sql<boolean>`signals.dedupe_key = runs.id::text`)
            .limit(1)
            .as('ended'),
        ])
        .where((where) =>
          where.or([
            where('runs.id', '=', root),
            where('runs.trigger_key', 'like', `part:${root}:%`),
          ]),
        )
        .where('runs.id', '!=', context.runId)
        .execute();
      return ok(rows.flatMap((row) => pullOf(projects, row)));
    });
}

/**
 * Reads how a run ended without a pull request: declined or covered, as its signal says, or failed, with its failure's message.
 * @param row The run's state, stored failure and kept signal.
 * @returns The ending, or null for a run that has not ended so.
 */
function endingOf(row: {
  readonly status: string;
  readonly failure: unknown;
  readonly ended: unknown;
}): PartPull['ending'] {
  const ended = PartEnded.safeParse(row.ended);
  if (ended.success) return { ending: ended.data.ending, reason: ended.data.reason };
  if (row.status !== 'failed') return null;
  const reason = FailureMessage.safeParse(row.failure).data?.message ?? 'The run failed.';
  return { ending: 'failed', reason: reason.slice(0, reasonLimit) };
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
  },
): PartPull[] {
  const first = projects.find((project) => project.file.project.name === row.slug)?.file
    .repositories[0];
  const repository = PullWatch.shape.repository.safeParse(
    first === undefined ? '' : repositoryNameOf(first.url),
  );
  const url = DraftPull.safeParse(row.draft).data?.pull.url ?? null;
  const ending = endingOf(row);
  return repository.success && (url !== null || ending !== null)
    ? [{ repository: repository.data, url, ending }]
    : [];
}
