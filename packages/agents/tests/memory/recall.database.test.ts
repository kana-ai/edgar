import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, projectId, type Embedder } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { recallMemories, recallStatement } from '../../src/memory/recall';
import { captureMemory, type CaptureInput } from '../../src/memory/slots';

const fresh = await freshDatabase();
const database = fresh.database;
const signal = new AbortController().signal;

afterAll(fresh.drop);

const row = await database
  .insertInto('projects')
  .values({ slug: 'recall', name: 'recall', path: 'projects/recall', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();
const scope = { projectId: projectId.parse(row.id), agentId: null };

const embedder: Embedder = {
  model: 'fake-model',
  embed: (text) =>
    Promise.resolve(
      ok({ model: 'fake-model', vector: text.includes('release') ? [1, 0] : [0, 1] }),
    ),
};

/**
 * Builds an agent-scope entry so it is active at once.
 * @param title The entry's title.
 * @param body The entry's text.
 * @returns The entry.
 */
function entry(title: string, body: string): CaptureInput {
  return {
    kind: 'fact',
    title,
    body,
    tags: [],
    actor: { principal: 'system', id: 's', release: 'test' },
    sourceRunId: null,
  };
}

const tests = await captureMemory(
  database,
  scope,
  entry('Running tests', 'Run bun test before every commit'),
  0,
  { signal },
);
const shipping = await captureMemory(
  database,
  scope,
  entry('Shipping', 'A release waits for a green build'),
  1,
  { signal, embedder },
);
await database.updateTable('memories').set({ status: 'active' }).execute();

describe('recall', () => {
  test('uses the ParadeDB scan with the project and status filters pushed into it', async () => {
    const plan = await sql<{
      'QUERY PLAN': string;
    }>`EXPLAIN ${recallStatement(scope, 'tests', undefined, 10)}`.execute(database);
    const text = plan.rows.map((line) => line['QUERY PLAN']).join('\n');
    expect(text).toContain('Custom Scan (ParadeDB');
    expect(text).toContain('{"term":{"field":"project_id"');
    expect(text).toContain('{"term":{"field":"status","value":"active"}}');
  });

  test('without an embedder, lexical results still rank and case does not matter', async () => {
    const recalled = await recallMemories(database, scope, 'TESTS', { signal });
    expect(recalled.ok ? recalled.value.entries.map((memory) => memory.title) : []).toEqual([
      'Running tests',
    ]);
    expect([tests.ok, shipping.ok]).toEqual([true, true]);
  });

  test('with an embedder, an entry of the same model is found by meaning', async () => {
    const recalled = await recallMemories(database, scope, 'when can we release', {
      signal,
      embedder,
    });
    expect(recalled.ok ? recalled.value.entries.map((memory) => memory.title) : []).toEqual([
      'Shipping',
    ]);
  });

  test('a failed embedding falls back to lexical-only and says so', async () => {
    const down: Embedder = {
      model: 'fake-model',
      embed: () =>
        Promise.resolve(
          err({
            code: 'error_embedding_unavailable',
            kind: 'unavailable',
            message: 'The embedding provider could not be reached.',
            fix: 'Try again later.',
            retry: 'temporary',
            progress: 'refused',
            provider: 'fake',
            operation: 'embed',
            target: 'fake-model',
            vendorCode: undefined,
            cause: undefined,
          }),
        ),
    };
    expect(
      await recallMemories(database, scope, 'tests', { signal, embedder: down }),
    ).toMatchObject({
      ok: true,
      value: {
        entries: [{ title: 'Running tests' }],
        degraded: { reason: 'embedding_unavailable', code: 'error_embedding_unavailable' },
      },
    });
    expect(await recallMemories(database, scope, 'tests', { signal })).toMatchObject({
      ok: true,
      value: { degraded: null },
    });
  });

  test('the tokenizer splits and lowercases as the index does', async () => {
    const tokens = await sql<{
      tokens: string[];
    }>`SELECT ${'Running the Tests'}::pdb.unicode_words::text[] AS tokens`.execute(database);
    expect(tokens.rows).toEqual([{ tokens: ['running', 'the', 'tests'] }]);
  });

  test('search text is a bind parameter, so a quote is harmless', async () => {
    expect(await recallMemories(database, scope, "it's' OR 1=1 --", { signal })).toMatchObject({
      ok: true,
    });
  });
});
