import { ok, type Embedder, type ProviderError, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { vectorText } from './vector';

/** How many memories one pass embeds, so a long backlog never holds a pass for minutes. */
const passLimit = 20;

/** How long one memory's embedding may take. */
const timeoutMilliseconds = 10_000;

/** What one pass embedded, the tokens the provider counted for it, and the failure that ended it early, if any. */
export interface EmbedTally {
  readonly checked: number;
  readonly tokens: number;
  readonly failure?: ProviderError;
}

/**
 * Stores a memory's vector, unless another worker stored one of the same model first.
 * @param database The database.
 * @param id The memory.
 * @param vector The vector.
 * @param model The embedder's model.
 * @returns Nothing, or the database failure.
 */
async function store(
  database: Database,
  id: string,
  vector: readonly number[],
  model: string,
): Promise<Result<unknown, DatabaseFailure>> {
  return read(database, (open) =>
    open
      .updateTable('memories')
      .set({ embedding: vectorText(vector), embedding_model: model })
      .where('id', '=', id)
      .where(sql<boolean>`embedding_model IS DISTINCT FROM ${model}`)
      .execute(),
  );
}

/**
 * Embeds accepted memories that have no vector of the embedder's model: new ones, ones saved while the provider was down, and all of them after the model changes. The first failure ends the pass, and the next pass tries again.
 * shortcut: workers do not claim memories, so two may embed the same one in the same minute and the first stored vector wins; claim rows when many memories are saved at once.
 * @param database The database.
 * @param embedder The embedder.
 * @param signal Stops the pass.
 * @returns How many memories got a vector, the tokens counted and what ended the pass early, or the database failure.
 */
export async function embedMissing(
  database: Database,
  embedder: Embedder,
  signal: AbortSignal,
): Promise<Result<EmbedTally, DatabaseFailure>> {
  const missing = await read(database, (reader) =>
    reader
      .selectFrom('memories')
      .select(['id', 'title', 'body'])
      .where('status', '=', 'active')
      .where(sql<boolean>`embedding_model IS DISTINCT FROM ${embedder.model}`)
      .orderBy(sql`random()`)
      .limit(passLimit)
      .execute(),
  );
  if (!missing.ok) return missing;
  let checked = 0;
  let tokens = 0;
  for (const { id, title, body } of missing.value) {
    if (signal.aborted) break;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]);
    const embedded = await embedder.embed(`${title}\n\n${body}`, limit);
    if (!embedded.ok) return ok({ checked, tokens, failure: embedded.error });
    tokens += embedded.value.tokens ?? 0;
    const stored = await store(database, id, embedded.value.vector, embedded.value.model);
    if (!stored.ok) return stored;
    checked += 1;
  }
  return ok({ checked, tokens });
}
