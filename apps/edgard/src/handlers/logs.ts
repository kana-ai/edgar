import type { Project } from '@edgar/configuration';
import { LogsFound, type OutputOf } from '@edgar/contracts';
import {
  err,
  ok,
  problem,
  type ExtensionMount,
  type MountContext,
  type MountedTool,
  type Problem,
  type Result,
} from '@edgar/core';
import type { Redact } from '@edgar/runtime';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, HandlerContext, ParsedOf } from '../http/pipeline';
import { canSee } from './projects';

/** The name a log mount gives its search tool, which agents call as `<mountId>__search`. */
const searchTool = 'search';

/** The most characters of a search's own reason a refusal carries. */
const reasonChars = 300;

/** One log source a project can search: the mount its `[[investigate]]` entry reads, and that mount's search tool. */
interface LogSearch {
  readonly source: string;
  readonly tool: MountedTool;
}

/** What the logs handler needs: the log sources of each project, undefined for a project not in the workspace, and the redactor of the workspace's secrets. */
export interface LogsDependencies {
  readonly logSearches: (project: string) => readonly LogSearch[] | undefined;
  readonly redact: Redact;
}

/** What a log search answers, as an agent's session reads it: the entries it found, or why it found none. */
const SearchAnswer = z.discriminatedUnion('status', [
  LogsFound.omit({ source: true }).extend({ status: z.literal('found') }),
  z.strictObject({
    status: z.enum(['rate_limited', 'unavailable', 'invalid']),
    message: z.string(),
  }),
]);

/**
 * Finds the search tool of each project's log sources: each mount an `[[investigate]]` entry reads that offers a search, in the project file's order. A mount whose tools fail to build is left out, since the worker reports it.
 * @param projects The workspace's projects.
 * @param mounts The mounted extensions.
 * @param context The host context the tools are built with.
 * @returns A lookup by project name, undefined for a project not in the workspace.
 */
export function logSearchesOf(
  projects: readonly Project[],
  mounts: readonly ExtensionMount[],
  context: MountContext,
): LogsDependencies['logSearches'] {
  const tools = new Map(
    mounts.flatMap((mount) => {
      const built = mount.tools?.(context);
      return built?.ok === true
        ? built.value.map((tool): [string, MountedTool] => [tool.name, tool])
        : [];
    }),
  );
  return (name) => {
    const project = projects.find((entry) => entry.file.project.name === name);
    return project?.file.investigate.flatMap((entry) => {
      const tool = tools.get(`${entry.source}__${searchTool}`);
      return tool === undefined ? [] : [{ source: entry.source, tool }];
    });
  };
}

/**
 * Picks the log source to search: the one named, or the project's first.
 * @param dependencies The log sources of each project.
 * @param input The search.
 * @param context Who asks.
 * @returns The source, or why there is none to search.
 */
function searchOf(
  dependencies: LogsDependencies,
  input: ParsedOf<'logsQuery'>,
  context: HandlerContext,
): Result<LogSearch, Problem> {
  const { project, source } = input;
  const searches = canSee(context.scope, project) ? dependencies.logSearches(project) : undefined;
  if (searches === undefined) return err(problem(errors, 'error_project_not_found', { project }));
  const first = searches[0];
  if (first === undefined) return err(problem(errors, 'error_logs_unmounted', { project }));
  if (source === undefined) return ok(first);
  const named = searches.find((search) => search.source === source);
  if (named !== undefined) return ok(named);
  const sources = searches.map((search) => search.source).join(', ');
  return err(problem(errors, 'error_logs_source_unknown', { project, source, sources }));
}

/**
 * Reads what a search answered: its entries, or a refusal that says why it found none.
 * @param source The log source searched.
 * @param value What the search answered, redacted.
 * @returns The route's answer, or the refusal.
 */
function foundOf(source: string, value: unknown): Result<OutputOf<'logsQuery'>, Problem> {
  const parsed = SearchAnswer.safeParse(value);
  if (!parsed.success) {
    const reason = parsed.error.issues.map((issue) => issue.path.join('.') || '(value)').join(', ');
    return err(problem(errors, 'error_logs_search_unreadable', { source, reason }));
  }
  const answer = parsed.data;
  switch (answer.status) {
    case 'found':
      return ok({
        source,
        start: answer.start,
        end: answer.end,
        entries: answer.entries,
        complete: answer.complete,
        notes: answer.notes,
      });
    case 'invalid':
      return err(
        problem(errors, 'error_logs_search_invalid', {
          source,
          reason: answer.message.slice(0, reasonChars),
        }),
      );
    case 'rate_limited':
    case 'unavailable':
      return err(
        problem(errors, 'error_logs_search_unavailable', {
          source,
          reason: answer.message.slice(0, reasonChars),
        }),
      );
    default:
      answer satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Builds the handler that searches a project's logs for a text through the same search tool agents call, which bounds the window and the entries and marks each text untrusted; its answer is redacted of the workspace's secrets.
 * @param dependencies The log sources of each project and the redactor.
 * @returns The handler.
 */
export function createLogsQuery(dependencies: LogsDependencies): Handler<'logsQuery'> {
  return async (input, context) => {
    const search = searchOf(dependencies, input, context);
    if (!search.ok) return search;
    const { text, start, end, limit } = input;
    const answered = await search.value.tool.run(
      { text, start, end, limit },
      { signal: context.signal },
    );
    if (!answered.ok) return answered;
    return foundOf(search.value.source, dependencies.redact(answered.value));
  };
}
