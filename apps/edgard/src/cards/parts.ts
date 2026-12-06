import type { CardPorts, PartPull } from '@edgar/extension-workflows';
import type { Project } from '@edgar/configuration';
import { err, memberId, microUsd, ok, problem, projectId, runId } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { createRun, PullWatch, shareCard } from '@edgar/engine';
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
 * Builds the port that lists the pull requests the other runs of a run's change opened so far: the run that planned the change and each part's run, by the repository of its project and the address its latest draft step stored.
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
        .select(['projects.slug'])
        .select((select) =>
          select
            .selectFrom('steps')
            .select('steps.output')
            .whereRef('steps.run_id', '=', 'runs.id')
            .where('steps.name', '=', 'draft')
            .where('steps.output', 'is not', null)
            .orderBy('steps.seq', 'desc')
            .limit(1)
            .as('draft'),
        )
        .where((where) =>
          where.or([
            where('runs.id', '=', root),
            where('runs.trigger_key', 'like', `part:${root}:%`),
          ]),
        )
        .where('runs.id', '!=', context.runId)
        .execute();
      return ok(rows.flatMap((row) => pullOf(projects, row.slug, row.draft)));
    });
}

/**
 * Pairs a run's project repository with the pull request its draft step stored.
 * @param projects The workspace's projects.
 * @param slug The run's project.
 * @param draft The draft step's stored output, null before it opened one.
 * @returns The pull request, or nothing when the run has none or its project is gone.
 */
function pullOf(projects: readonly Project[], slug: string, draft: unknown): PartPull[] {
  const first = projects.find((project) => project.file.project.name === slug)?.file
    .repositories[0];
  const repository = PullWatch.shape.repository.safeParse(
    first === undefined ? '' : repositoryNameOf(first.url),
  );
  const pull = DraftPull.safeParse(draft);
  return repository.success && pull.success
    ? [{ repository: repository.data, url: pull.data.pull.url }]
    : [];
}
