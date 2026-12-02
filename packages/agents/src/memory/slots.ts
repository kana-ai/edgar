import {
  err,
  ok,
  problem,
  type Embedder,
  type Embedding,
  type Problem,
  type ProjectId,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  jsonb,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type memoryKinds,
} from '@edgar/database';
import { sql } from 'kysely';
import { memoryId, type AgentId, type MemoryId } from '../definitions/names';
import { errors } from '../error';
import { vectorText } from './vector';

/** Where a memory lives: a project's shared scope, or one agent's own scope in it. */
export interface MemoryScope {
  readonly projectId: ProjectId;
  readonly agentId: AgentId | null;
}

/** What a memory entry records. */
export type MemoryKind = (typeof memoryKinds)[number];

/** Who wrote an entry: the principal, its id and the release that ran. */
export type MemoryActor = {
  readonly principal: 'member' | 'agent' | 'system';
  readonly id: string;
  readonly release: string;
};

/** An entry to capture into a scope. */
export interface CaptureInput {
  readonly kind: MemoryKind;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly actor: MemoryActor;
  readonly sourceRunId: RunId | null;
}

/** The caps of one scope; a capture over them is refused, never trimmed. */
export interface ScopeLimits {
  readonly entries: number;
  readonly bytes: number;
}

/** The caps the `memory_scopes` checks allow. */
export const defaultScopeLimits: ScopeLimits = { entries: 5000, bytes: 20_000_000 };

/** A scope's revision and size, read under its row lock. */
export interface ScopeState {
  readonly revision: number;
  readonly entries: number;
  readonly bytes: number;
}

/** A captured entry: agent memory is active at once, project memory waits for an Operator. */
export interface Captured {
  readonly id: MemoryId;
  readonly status: 'proposed' | 'active';
  readonly revision: number;
}

/**
 * Decides whether a capture may go ahead: the revision must match, and the caps must hold.
 * @param state The scope, read under its lock.
 * @param expectedRevision The revision the caller read.
 * @param bytes The entry's size in bytes.
 * @param limits The scope's caps.
 * @returns The refusal, or undefined when the capture may go ahead.
 */
export function decideCapture(
  state: ScopeState,
  expectedRevision: number,
  bytes: number,
  limits: ScopeLimits,
): Problem | undefined {
  if (state.revision !== expectedRevision) {
    return problem(errors, 'error_memory_revision_conflict', {
      current: state.revision,
      expected: expectedRevision,
    });
  }
  if (state.entries + 1 > limits.entries) {
    return problem(errors, 'error_memory_scope_full', { limit: 'entries', max: limits.entries });
  }
  if (state.bytes + bytes > limits.bytes) {
    return problem(errors, 'error_memory_scope_full', { limit: 'bytes', max: limits.bytes });
  }
  return undefined;
}

/**
 * Hashes an entry's content, the key a scope dedupes by.
 * @param entry The entry.
 * @returns The sha256 of its kind, title and body.
 */
function contentSha256(entry: CaptureInput): Buffer {
  return new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([entry.kind, entry.title, entry.body]))
    .digest();
}

/**
 * Creates the scope row unless it exists, then locks it and reads its state.
 * @param open The open transaction.
 * @param scope The scope.
 * @returns The scope's state.
 */
async function lockScope(open: DatabaseTransaction, scope: MemoryScope): Promise<ScopeState> {
  await open
    .insertInto('memory_scopes')
    .values({ project_id: scope.projectId, agent_id: scope.agentId })
    .onConflict((conflict) => conflict.columns(['project_id', 'agent_id']).doNothing())
    .execute();
  return open
    .selectFrom('memory_scopes')
    .select(['revision', 'entries', 'bytes'])
    .where('project_id', '=', scope.projectId)
    .where(sql<boolean>`agent_id IS NOT DISTINCT FROM ${scope.agentId}`)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

/**
 * Inserts the entry unless the scope holds the same content.
 * @param open The open transaction.
 * @param scope The scope.
 * @param entry The entry.
 * @param embedding The entry's embedding, when an embedder is configured.
 * @returns The new entry's id, or error_memory_duplicate with the existing id.
 */
async function insertEntry(
  open: DatabaseTransaction,
  scope: MemoryScope,
  entry: CaptureInput,
  embedding: Embedding | undefined,
): Promise<Result<MemoryId, Problem>> {
  const sha256 = contentSha256(entry);
  const inserted = await open
    .insertInto('memories')
    .values({
      project_id: scope.projectId,
      agent_id: scope.agentId,
      kind: entry.kind,
      status: scope.agentId === null ? 'proposed' : 'active',
      title: entry.title,
      body: entry.body,
      tags: [...entry.tags],
      content_sha256: sha256,
      embedding: embedding === undefined ? null : vectorText(embedding.vector),
      embedding_model: embedding?.model ?? null,
      actor: jsonb({ ...entry.actor }),
      source_run_id: entry.sourceRunId,
    })
    .onConflict((conflict) =>
      conflict.columns(['project_id', 'agent_id', 'content_sha256']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  if (inserted !== undefined) return ok(memoryId.parse(inserted.id));
  const existing = await open
    .selectFrom('memories')
    .select('id')
    .where('project_id', '=', scope.projectId)
    .where(sql<boolean>`agent_id IS NOT DISTINCT FROM ${scope.agentId}`)
    .where('content_sha256', '=', sha256)
    .executeTakeFirstOrThrow();
  return err(problem(errors, 'error_memory_duplicate', { existing: existing.id }));
}

/**
 * Captures an entry inside an open transaction: lock the scope, compare its revision, check the caps, insert, bump.
 * @param open The open transaction.
 * @param scope The scope.
 * @param entry The entry.
 * @param expectedRevision The scope revision the caller read.
 * @param options The entry's embedding and the scope's caps.
 * @returns The captured entry, or the refusal.
 */
export async function writeCapture(
  open: DatabaseTransaction,
  scope: MemoryScope,
  entry: CaptureInput,
  expectedRevision: number,
  options: { readonly embedding?: Embedding; readonly limits?: ScopeLimits } = {},
): Promise<Result<Captured, Problem>> {
  const state = await lockScope(open, scope);
  const bytes = Buffer.byteLength(entry.title) + Buffer.byteLength(entry.body);
  const refusal = decideCapture(
    state,
    expectedRevision,
    bytes,
    options.limits ?? defaultScopeLimits,
  );
  if (refusal !== undefined) return err(refusal);
  const id = await insertEntry(open, scope, entry, options.embedding);
  if (!id.ok) return id;
  const bumped = await open
    .updateTable('memory_scopes')
    .set((columns) => ({
      revision: sql<number>`${columns.ref('revision')} + 1`,
      entries: sql<number>`${columns.ref('entries')} + 1`,
      bytes: sql<number>`${columns.ref('bytes')} + ${bytes}`,
    }))
    .where('project_id', '=', scope.projectId)
    .where(sql<boolean>`agent_id IS NOT DISTINCT FROM ${scope.agentId}`)
    .returning('revision')
    .executeTakeFirstOrThrow();
  return ok({
    id: id.value,
    status: scope.agentId === null ? 'proposed' : 'active',
    revision: bumped.revision,
  });
}

/**
 * Captures an entry: embeds it first when an embedder is configured, then writes it in one transaction.
 * @param database The database.
 * @param scope The scope.
 * @param entry The entry.
 * @param expectedRevision The scope revision the caller read.
 * @param options The embedder, the cancel signal and the caps.
 * @returns The captured entry, or the refusal, the embedding failure or the database failure.
 */
export async function captureMemory(
  database: Database,
  scope: MemoryScope,
  entry: CaptureInput,
  expectedRevision: number,
  options: {
    readonly embedder?: Embedder;
    readonly signal: AbortSignal;
    readonly limits?: ScopeLimits;
  },
): Promise<Result<Captured, Problem | ProviderError | DatabaseFailure>> {
  const embedded = await options.embedder?.embed(`${entry.title}\n\n${entry.body}`, options.signal);
  if (embedded !== undefined && !embedded.ok) return embedded;
  const write = embedded === undefined ? {} : { embedding: embedded.value };
  return transaction(
    database,
    (open) =>
      writeCapture(open, scope, entry, expectedRevision, {
        ...write,
        ...(options.limits === undefined ? {} : { limits: options.limits }),
      }),
    { signal: options.signal },
  );
}

/**
 * Accepts a proposed project memory, so recall returns it.
 * @param open The open transaction.
 * @param projectId The project.
 * @param id The entry.
 * @returns The entry's id, or error_memory_not_found or error_memory_not_proposed.
 */
export async function acceptMemory(
  open: DatabaseTransaction,
  projectId: ProjectId,
  id: MemoryId,
): Promise<Result<MemoryId, Problem>> {
  const accepted = await open
    .updateTable('memories')
    .set({ status: 'active', updated_at: sql<Date>`now()` })
    .where('id', '=', id)
    .where('project_id', '=', projectId)
    .where('status', '=', 'proposed')
    .returning('id')
    .executeTakeFirst();
  if (accepted !== undefined) return ok(id);
  const found = await open
    .selectFrom('memories')
    .select('status')
    .where('id', '=', id)
    .where('project_id', '=', projectId)
    .executeTakeFirst();
  if (found === undefined) return err(problem(errors, 'error_memory_not_found', { id }));
  return err(problem(errors, 'error_memory_not_proposed', { id, status: found.status }));
}
