import type { Scope } from '@edgar/access';
import { ProjectName } from '@edgar/configuration';
import {
  err,
  ok,
  problem,
  projectId,
  runId,
  type Problem,
  type Result,
  type WriteOrder,
  type Writing,
  writePromptLimit,
} from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { createRun, type Workflow } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { canSend } from './access';
import { answerBudget } from './chat';
import { cents, failureText } from './format';
import { liveProjects, seesCosts } from './projects';
import { findRun } from './record';

/**
 * The document.write workflow a writing run is pinned to, so a worker that runs it claims the run.
 * shortcut: the fingerprint is copied from document.write's step shape, since the API process holds no workflow; read it from documentWrite of @edgar/extension-workflows once the API process may load it (extensions/workflows/tests/document/write.test.ts guards the copy).
 */
export const documentPin = {
  name: 'document.write',
  fingerprint: '9dd9a8c92402fc6f9f22fb7e41222b8656a0f8ede509d9a812f4ed9396f9e3bd',
} as const satisfies Pick<Workflow, 'name' | 'fingerprint'>;

/** A writing run has ninety minutes to write. */
const writeSeconds = 90 * 60;

/** What a writing run keeps of its mount, so another mount cannot read it. */
const Settings = z.object({ mount: z.string() });

/** What the written step stores: the document. */
const Written = z.object({ text: z.string() });

/** What the writing ports need: the database, the release a run names, and the cap of one Chat answer, which a writing run shares. */
export interface WritingDependencies {
  readonly database: Database;
  readonly release: string;
  readonly chatAnswerUsd?: number | undefined;
}

/**
 * Finds the live project an order names by id or slug, where the caller is Operator or above.
 * @param database The typed database.
 * @param scope Who asks.
 * @param project The project's id or slug.
 * @returns The project's id and slug, error_project_not_found, error_write_denied, or the database failure.
 */
async function writableProject(
  database: Database,
  scope: Scope,
  project: string,
): Promise<Result<{ readonly id: string; readonly slug: string }, Problem>> {
  const live = await liveProjects(database, scope);
  if (!live.ok) return live;
  const found = [...live.value].find(([id, slug]) => id === project || slug === project);
  if (found === undefined) return err(problem(errors, 'error_project_not_found', { project }));
  const [id, slug] = found;
  if (canSend(scope, slug)) return ok({ id, slug });
  const name = ProjectName.safeParse(slug);
  const role = name.success ? scope.roleIn(name.data) : 'none';
  return err(problem(errors, 'error_write_denied', { project: slug, role }));
}

/** Starts a writing run for a mount, or finds the one its key already started. */
export type Write = (
  mountId: string,
  scope: Scope,
  order: WriteOrder,
) => Promise<Result<{ readonly runId: string; readonly started: boolean }, Problem>>;

/** A writer agent's name: `writer`, or a variant such as `writer-opus`. */
const writerName = /^writer(-[a-z0-9]+)*$/;

/**
 * Builds the start of a writing run: one document.write run per mount and key in the project the order names, requested by the caller and capped like a Chat answer.
 * The order's agent must be `writer` or a variant such as `writer-opus`, so an extension can only pick among the workspace's writers, each with its own model.
 * A prompt over `writePromptLimit` is refused here, since document.write's first step would refuse it and fail the run.
 * @param dependencies The database, the release and the cap.
 * @returns The start.
 */
export function createWrite(dependencies: WritingDependencies): Write {
  const { database, release } = dependencies;
  const budget = answerBudget(dependencies.chatAnswerUsd);
  return async (mountId, scope, order) => {
    if (order.agent !== undefined && !writerName.test(order.agent))
      return err(problem(errors, 'error_write_agent_invalid', { agent: order.agent.slice(0, 40) }));
    const length = order.prompt.trim().length;
    if (length > writePromptLimit)
      return err(
        problem(errors, 'error_write_prompt_too_long', { length, limit: writePromptLimit }),
      );
    const project = await writableProject(database, scope, order.project);
    if (!project.ok) return project;
    const member = scope.principal.kind === 'member' ? scope.principal.member : null;
    return transaction(database, async (open) => {
      const created = await createRun(open, {
        projectId: projectId.parse(project.value.id),
        workflow: documentPin,
        release,
        triggerKey: `x:${mountId}:${order.key}`,
        title: order.title.slice(0, 120),
        ticket: null,
        requestedBy: member,
        budget,
        deadline: new Date(Date.now() + writeSeconds * 1000),
        settings: { mode: 'feeder_team', mount: mountId },
        input: {
          prompt: order.prompt,
          ...(order.agent === undefined ? {} : { agent: order.agent }),
        },
        actor: { kind: 'member', id: scope.key },
      });
      return ok({ runId: created.runId, started: created.created });
    });
  };
}

/** Reads a writing run a mount started. */
export type ReadWriting = (
  mountId: string,
  scope: Scope,
  id: string,
) => Promise<Result<Writing, Problem>>;

/**
 * Reads the document a run's written step stored, once it succeeded.
 * @param database The typed database.
 * @param id The run.
 * @returns The text, null before it is written, or the database failure.
 */
async function writtenText(
  database: Database,
  id: string,
): Promise<Result<string | null, Problem>> {
  const step = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .select('output')
      .where('run_id', '=', id)
      .where('name', '=', 'written')
      .where('status', '=', 'succeeded')
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!step.ok) return step;
  const written = Written.safeParse(step.value?.output);
  return ok(written.success ? written.data.text : null);
}

/**
 * Builds the read of a writing run: only a document.write run of this mount the caller may see, with its cost only for an Admin.
 * @param dependencies The database.
 * @returns The read.
 */
export function createWriting(dependencies: Pick<WritingDependencies, 'database'>): ReadWriting {
  const { database } = dependencies;
  return async (mountId, scope, id) => {
    const missing = err(problem(errors, 'error_writing_not_found', { run: id, mount: mountId }));
    if (!runId.safeParse(id).success) return missing;
    const found = await findRun(database, scope, id);
    if (!found.ok) return found.error.code === 'error_run_not_found' ? missing : found;
    const { run } = found.value;
    const settings = Settings.safeParse(run.settings);
    if (run.workflow !== documentPin.name || settings.data?.mount !== mountId) return missing;
    const text = await writtenText(database, id);
    if (!text.ok) return text;
    return ok({
      runId: run.id,
      state: run.status,
      costCents: seesCosts(scope) ? cents(run.spent_micro_usd) : null,
      text: text.value,
      failure: failureText(run.failure),
      startedAt: run.started_at?.toISOString() ?? null,
      finishedAt: run.finished_at?.toISOString() ?? null,
    });
  };
}
