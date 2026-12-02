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
  { signal },
);
await database.updateTable('memories').set({ status: 'active' }).execute();
for (const [title, model, vector] of [
  ['Running tests', 'old-model', '[0,1]'],
  ['Shipping', 'fake-model', '[1,0]'],
] as const)
  await database
    .updateTable('memories')
    .set({ embedding: vector, embedding_model: model })
    .where('title', '=', title)
    .execute();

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
    const recalled = await recallMemories(database, scope, 'TESTS');
    expect(recalled.ok ? recalled.value.entries.map((memory) => memory.title) : []).toEqual([
      'Running tests',
    ]);
    expect([tests.ok, shipping.ok]).toEqual([true, true]);
  });

  test('with an embedder, an entry of the same model is found by meaning', async () => {
    const recalled = await recallMemories(database, scope, 'when can we release', {
      embedded: await embedder.embed('when can we release', signal),
    });
    expect(recalled.ok ? recalled.value.entries.map((memory) => memory.title) : []).toEqual([
      'Shipping',
    ]);
  });

  test('a failed embedding falls back to lexical-only and says so', async () => {
    expect(
      await recallMemories(database, scope, 'tests', {
        embedded: await down.embed('tests', signal),
      }),
    ).toMatchObject({
      ok: true,
      value: {
        entries: [{ title: 'Running tests' }],
        degraded: { reason: 'embedding_unavailable', code: 'error_embedding_unavailable' },
      },
    });
    expect(await recallMemories(database, scope, 'tests')).toMatchObject({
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
    expect(await recallMemories(database, scope, "it's' OR 1=1 --")).toMatchObject({
      ok: true,
    });
  });
});

describe('the mix of words and meaning', () => {
  const near = [1, 0];
  const far = [0.6, 0.8];
  /**
   * Adds an accepted entry to a project of its own.
   * @param project The project.
   * @param title The entry's title.
   * @param vector The entry's vector, none when it has not been embedded yet.
   * @param revision The scope's revision.
   */
  async function add(
    project: typeof scope,
    title: string,
    vector: readonly number[] | null,
    revision: number,
  ): Promise<void> {
    const captured = await captureMemory(database, project, entry(title, title), revision, {
      signal,
    });
    if (!captured.ok) throw new Error(`the capture failed: ${captured.error.code}`);
    await database
      .updateTable('memories')
      .set({
        status: 'active',
        embedding: vector === null ? null : `[${vector.join(',')}]`,
        embedding_model: vector === null ? null : 'fake-model',
      })
      .where('id', '=', captured.value.id)
      .execute();
  }

  /**
   * Creates a project.
   * @param slug Its slug.
   * @returns Its scope.
   */
  async function project(slug: string): Promise<typeof scope> {
    const made = await database
      .insertInto('projects')
      .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'd' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { projectId: projectId.parse(made.id), agentId: null };
  }

  /**
   * Searches and returns the titles and scores.
   * @param within The scope.
   * @param text The search text.
   * @returns Each entry's title and score, best first.
   */
  async function found(within: typeof scope, text: string): Promise<[string, number][]> {
    const recalled = await recallMemories(database, within, text, {
      embedded: ok({ model: 'fake-model', vector: near }),
    });
    if (!recalled.ok) throw new Error(`the recall failed: ${recalled.error.code}`);
    return recalled.value.entries.map(({ title, score }) => [title, Number(score.toFixed(3))]);
  }

  test('leans on words for one word and on meaning for a sentence', async () => {
    const within = await project('mix');
    await add(within, 'gadget', far, 0);
    await add(within, 'other', near, 1);
    expect(await found(within, ' gadget ')).toEqual([
      ['gadget', 0.8],
      ['other', 0.5],
    ]);
    expect(await found(within, 'the gadget')).toEqual([
      ['other', 0.75],
      ['gadget', 0.7],
    ]);
  });

  test('scores an entry not embedded yet on words alone, so a new memory is found at once', async () => {
    const within = await project('fresh');
    await add(within, 'gadget', null, 0);
    await add(within, 'other', near, 1);
    expect(await found(within, 'the gadget')).toEqual([
      ['gadget', 1],
      ['other', 0.75],
    ]);
  });

  test('keeps to words when no entry is near in meaning', async () => {
    const within = await project('opposite');
    await add(within, 'gadget', [-1, 0], 0);
    await add(within, 'other', [-0.6, 0.8], 1);
    expect(await found(within, 'the gadget')).toEqual([
      ['gadget', 1],
      ['other', 0],
    ]);
  });
});
