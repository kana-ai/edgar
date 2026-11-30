import type { Scope } from '@edgar/access';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { errors } from '../error';
import type { ParsedOf } from '../http/pipeline';
import { liveProjects, type Visible } from './projects';
import { findRun } from './record';
import { canSend, memberOf, sendable } from './access';

/**
 * Reads the one project a message names as #slug, among the projects its sender may ask in; a hash inside a word, a longer name or two projects name none.
 * @param text The message.
 * @param slugs The projects the sender may ask in.
 * @returns The project, or undefined when the message names none or several.
 */
export function namedProject(text: string, slugs: readonly string[]): string | undefined {
  const tags = [...text.toLowerCase().matchAll(/(?:^|\s)#([a-z0-9][a-z0-9-]*)/g)];
  const named = new Set(tags.flatMap((tag) => tag[1] ?? []).filter((slug) => slugs.includes(slug)));
  return named.size === 1 ? [...named][0] : undefined;
}

/** Where a sent message goes: its project, the run it is about with that run's ticket, or null for the workspace thread, and whether it is a workspace question, about no run and naming no project. */
export interface Target {
  readonly projectId: string;
  readonly run: { readonly id: string; readonly ticket: string | null } | null;
  readonly workspace: boolean;
}

/**
 * Finds the project of the sender's latest run among the projects they may ask in.
 * @param database The typed database.
 * @param scope Who sends.
 * @param visible The projects the sender sees.
 * @param askable The projects the sender may ask in.
 * @returns The project, undefined when they started no run there, or the database failure.
 */
async function latestProject(
  database: Database,
  scope: Scope,
  visible: Visible,
  askable: readonly string[],
): Promise<Result<string | undefined, Problem>> {
  const member = memberOf(scope);
  const ids = [...visible].flatMap(([id, slug]) => (askable.includes(slug) ? [id] : []));
  if (member === undefined || ids.length === 0) return ok(undefined);
  const row = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select('project_id')
      .where('requested_by', '=', member)
      .where('project_id', 'in', ids)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  return ok(row.value === undefined ? undefined : visible.get(row.value.project_id));
}

/**
 * Picks the project a workspace question is charged to, among the projects that are not archived, since no worker takes a run of an archived one: the one the input names, else the one the text names as #slug, else the project of the sender's latest run they may ask in, else the first project they may ask in by name, else the only one they see. A sender who may ask in no project is refused.
 * @param database The typed database.
 * @param scope Who sends.
 * @param input The message.
 * @returns The project, a refusal, or the database failure.
 */
async function projectOf(
  database: Database,
  scope: Scope,
  input: ParsedOf<'chatSend'>,
): Promise<Result<Target, Problem>> {
  const visible = await liveProjects(database, scope);
  if (!visible.ok) return visible;
  const slugs = [...visible.value.values()];
  const askable = slugs.filter((slug) => canSend(scope, slug)).toSorted();
  const named = input.project ?? namedProject(input.text, askable);
  const latest =
    named === undefined
      ? await latestProject(database, scope, visible.value, askable)
      : ok(undefined);
  if (!latest.ok) return latest;
  const chosen = named ?? latest.value ?? askable[0] ?? (slugs.length === 1 ? slugs[0] : undefined);
  if (chosen === undefined)
    return err(problem(errors, 'error_chat_project_needed', { projects: 'none' }));
  const found = [...visible.value].find(([, slug]) => slug === chosen);
  if (found === undefined)
    return err(problem(errors, 'error_project_not_found', { project: chosen }));
  const allowed = sendable(scope, chosen);
  return allowed.ok
    ? ok({ projectId: found[0], run: null, workspace: named === undefined })
    : allowed;
}

/**
 * Picks where a message goes: the run it names, in that run's project and thread, else a project for the workspace thread.
 * @param database The typed database.
 * @param scope Who sends.
 * @param input The message.
 * @returns The target, a refusal, or the database failure.
 */
export async function targetOf(
  database: Database,
  scope: Scope,
  input: ParsedOf<'chatSend'>,
): Promise<Result<Target, Problem>> {
  if (input.runId === undefined) return projectOf(database, scope, input);
  const found = await findRun(database, scope, input.runId);
  if (!found.ok) return found;
  const allowed = sendable(scope, found.value.project);
  if (!allowed.ok) return allowed;
  const { run } = found.value;
  return ok({
    projectId: run.project_id,
    run: { id: run.id, ticket: run.ticket },
    workspace: false,
  });
}
