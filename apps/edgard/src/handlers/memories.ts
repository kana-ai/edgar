import { authorize, type Scope } from '@edgar/access';
import {
  acceptMemory,
  errors as memoryErrors,
  recallMemories,
  writeCapture,
  type CaptureInput,
  type Recalled,
} from '@edgar/agents';
import { ProjectName } from '@edgar/configuration';
import type { OutputOf } from '@edgar/contracts';
import {
  err,
  memoryId,
  ok,
  problem,
  projectId,
  type Embedder,
  type Problem,
  type ProjectId,
  type Result,
} from '@edgar/core';
import { read, transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { canSee, visibleProjects } from './projects';

/** What the memory handlers need: the database, the release a capture names, and the embedder when one is configured. */
export interface MemoryDependencies {
  readonly database: Database;
  readonly release: string;
  readonly embedder?: Embedder;
}

/** One memory as a search answers it. */
type Found = OutputOf<'memoriesSearch'>['memories'][number];

const maxBodyBytes = 65_536;

/** How long a search waits for its text's embedding before it matches by words only. */
const searchMilliseconds = 3_000;

/**
 * Turns a recalled entry into a search row; the title leads the content unless the body already starts with it.
 * @param entry The recalled entry.
 * @param project The slug of the entry's project.
 * @returns The row.
 */
function foundOf(entry: Recalled, project: string): Found {
  const content = entry.body.startsWith(entry.title)
    ? entry.body
    : `${entry.title}\n\n${entry.body}`;
  return {
    memoryId: entry.id,
    scope: project,
    kind: entry.kind,
    content: content.slice(0, maxBodyBytes),
    status: 'active',
    score: entry.score,
  };
}

/**
 * Reads a search cursor: the rank the page starts at.
 * @param cursor The cursor a page gave, if any.
 * @returns The rank, or `error_cursor_invalid`.
 */
function rankOf(cursor: string | undefined): Result<number, Problem> {
  const rank = cursor === undefined ? 0 : Number(cursor);
  return Number.isSafeInteger(rank)
    ? ok(rank)
    : err(problem(errors, 'error_cursor_invalid', { cursor: cursor ?? '' }));
}

/**
 * Builds the memory search: the accepted memory of each visible project, or of the one asked for, best first by the mixed score of words and meaning. The text is embedded once, each project is recalled on its own and the rows are merged by score; the cursor is the rank the next page starts at.
 * @param dependencies The database and the embedder.
 * @returns The handler.
 */
export function createMemoriesSearch(dependencies: MemoryDependencies): Handler<'memoriesSearch'> {
  const { database, embedder } = dependencies;
  return async (input, context) => {
    const rank = rankOf(input.cursor);
    if (!rank.ok) return rank;
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const embedded = await embedder?.embed(
      input.q,
      AbortSignal.any([context.signal, AbortSignal.timeout(searchMilliseconds)]),
    );
    const end = rank.value + input.limit;
    const found: Found[] = [];
    let degraded: string | null = null;
    for (const [id, slug] of visible.value) {
      if (input.project !== undefined && input.project !== slug) continue;
      const recalled = await recallMemories(
        database,
        { projectId: projectId.parse(id), agentId: null },
        input.q,
        { limit: end + 1, ...(embedded === undefined ? {} : { embedded }) },
      );
      if (!recalled.ok) return recalled;
      const lost = recalled.value.degraded;
      degraded ??= lost === null ? null : `${lost.reason}: ${lost.code}`.slice(0, 200);
      found.push(...recalled.value.entries.map((entry) => foundOf(entry, slug)));
    }
    const ranked = found.toSorted(
      (a, b) => b.score - a.score || a.memoryId.localeCompare(b.memoryId),
    );
    return ok({
      memories: ranked.slice(rank.value, end),
      nextCursor: ranked.length > end ? String(end) : null,
      degraded,
    });
  };
}

/**
 * Finds the project a member captures into: one they can see, where they may capture.
 * @param database The typed database.
 * @param scope The member's scope.
 * @param slug The project's slug.
 * @returns The project's id, `error_project_not_found`, the access refusal, or the database problem.
 */
async function captureTarget(
  database: Database,
  scope: Scope,
  slug: string,
): Promise<Result<ProjectId, Problem>> {
  const missing = err(problem(errors, 'error_project_not_found', { project: slug }));
  const name = ProjectName.safeParse(slug);
  if (!name.success || !canSee(scope, slug)) return missing;
  const allowed = authorize(scope, 'memory.capture', name.data);
  if (!allowed.ok) return allowed;
  const row = await read(database, (reader) =>
    reader.selectFrom('projects').select('id').where('slug', '=', slug).executeTakeFirst(),
  );
  if (!row.ok) return row;
  return row.value === undefined ? missing : ok(projectId.parse(row.value.id));
}

/**
 * Builds a project memory entry from captured content: its first line, at most 200 characters, is the title, and the whole content is the body.
 * @param content The content.
 * @param tags The tags.
 * @param actor Who captures, and the release.
 * @returns The entry.
 */
function entryOf(
  content: string,
  tags: readonly string[],
  actor: CaptureInput['actor'],
): CaptureInput {
  const line = content.trim().split('\n', 1)[0] ?? '';
  const title = (line === '' ? content : line).slice(0, 200).toWellFormed();
  return { kind: 'fact', title, body: content, tags, actor, sourceRunId: null };
}

/**
 * Creates the project's memory scope unless it exists, then locks it and reads its revision, so concurrent captures queue instead of racing on the revision.
 * @param open The open transaction.
 * @param project The project.
 * @returns The scope's revision.
 */
async function lockedRevision(open: DatabaseTransaction, project: ProjectId): Promise<number> {
  await open
    .insertInto('memory_scopes')
    .values({ project_id: project, agent_id: null })
    .onConflict((conflict) => conflict.columns(['project_id', 'agent_id']).doNothing())
    .execute();
  const locked = await open
    .selectFrom('memory_scopes')
    .select('revision')
    .where('project_id', '=', project)
    .where('agent_id', 'is', null)
    .forUpdate()
    .executeTakeFirstOrThrow();
  return locked.revision;
}

/**
 * Builds the capture handler: an operator of the project proposes a memory, which waits as proposed until someone accepts it. The scope's revision is read under its lock in the same transaction as the write, so a capture never loses a race to a stale revision, and the same content twice is refused as a duplicate.
 * @param dependencies The database and the release.
 * @returns The handler.
 */
export function createMemoriesCapture(
  dependencies: MemoryDependencies,
): Handler<'memoriesCapture'> {
  const { database, release } = dependencies;
  return async (input, context) => {
    const bytes = Buffer.byteLength(input.content);
    if (bytes > maxBodyBytes)
      return err(problem(errors, 'error_memory_too_large', { bytes, max: maxBodyBytes }));
    const target = await captureTarget(database, context.scope, input.project);
    if (!target.ok) return target;
    const scope = { projectId: target.value, agentId: null };
    const actor: CaptureInput['actor'] = { principal: 'member', id: context.scope.key, release };
    const entry = entryOf(input.content, input.tags ?? [], actor);
    const captured = await transaction(
      database,
      async (open) => writeCapture(open, scope, entry, await lockedRevision(open, target.value)),
      { signal: context.signal },
    );
    return captured.ok
      ? ok({ memoryId: captured.value.id, status: captured.value.status })
      : captured;
  };
}

/**
 * Builds the accept handler: an operator of the memory's project turns a proposed memory into an active one, which search and recall then return. A memory of a project the member cannot see is not found.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createMemoriesAccept(
  dependencies: Pick<MemoryDependencies, 'database'>,
): Handler<'memoriesAccept'> {
  const { database } = dependencies;
  return async (input, context) => {
    const id = memoryId.parse(input.memoryId);
    const found = await read(database, (reader) =>
      reader
        .selectFrom('memories')
        .innerJoin('projects', 'projects.id', 'memories.project_id')
        .select(['memories.project_id', 'projects.slug'])
        .where('memories.id', '=', id)
        .executeTakeFirst(),
    );
    if (!found.ok) return found;
    const row = found.value;
    if (row === undefined || !canSee(context.scope, row.slug))
      return err(problem(memoryErrors, 'error_memory_not_found', { id }));
    const allowed = authorize(context.scope, 'memory.accept', ProjectName.parse(row.slug));
    if (!allowed.ok) return allowed;
    const project = projectId.parse(row.project_id);
    const accepted = await transaction(database, (open) => acceptMemory(open, project, id), {
      signal: context.signal,
    });
    return accepted.ok ? ok({ memoryId: accepted.value, status: 'active' }) : accepted;
  };
}
