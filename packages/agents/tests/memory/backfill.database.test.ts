import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { err, ok, projectId, type Embedder } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { embedMissing } from '../../src/memory/backfill';
import { captureMemory } from '../../src/memory/slots';

const fresh = await freshDatabase();
const database = fresh.database;
const signal = new AbortController().signal;

afterAll(fresh.drop);

const embedder: Embedder = {
  model: 'fake-model',
  embed: () => Promise.resolve(ok({ model: 'fake-model', vector: [0, 1], tokens: 7 })),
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

const row = await database
  .insertInto('projects')
  .values({ slug: 'backfill', name: 'backfill', path: 'projects/backfill', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();
const scope = { projectId: projectId.parse(row.id), agentId: null };
const notes = [
  ['Running tests', 'Run bun test before every commit'],
  ['Shipping', 'A release waits for a green build'],
] as const;
for (const [index, [title, body]] of notes.entries()) {
  const captured = await captureMemory(
    database,
    scope,
    {
      kind: 'fact',
      title,
      body,
      tags: [],
      actor: { principal: 'system', id: 's', release: 'test' },
      sourceRunId: null,
    },
    index,
    { signal },
  );
  if (!captured.ok) throw new Error(`the capture failed: ${captured.error.code}`);
}

beforeEach(async () => {
  await database
    .updateTable('memories')
    .set({ status: 'active', embedding: null, embedding_model: null })
    .execute();
});

describe('embedMissing', () => {
  test('embeds each accepted memory once, and the old ones again when the model changes', async () => {
    expect(await embedMissing(database, embedder, signal)).toEqual(ok({ checked: 2, tokens: 14 }));
    expect(await embedMissing(database, embedder, signal)).toEqual(ok({ checked: 0, tokens: 0 }));
    const other: Embedder = {
      model: 'other-model',
      embed: () => Promise.resolve(ok({ model: 'other-model', vector: [1, 2, 3] })),
    };
    expect(await embedMissing(database, other, signal)).toEqual(ok({ checked: 2, tokens: 0 }));
    const models = await database.selectFrom('memories').select('embedding_model').execute();
    expect(models.map((memory) => memory.embedding_model)).toEqual(['other-model', 'other-model']);
  });

  test('ends the pass at a failure, with what stopped it, and leaves the memory for the next pass', async () => {
    const pass = await embedMissing(database, down, signal);
    expect(pass).toMatchObject({
      ok: true,
      value: { checked: 0, tokens: 0, failure: { code: 'error_embedding_unavailable' } },
    });
    expect(await embedMissing(database, embedder, signal)).toEqual(ok({ checked: 2, tokens: 14 }));
  });

  test('embeds no proposed memory, and the title with the body of each other one', async () => {
    await database.updateTable('memories').set({ status: 'proposed' }).execute();
    const seen: string[] = [];
    const noting: Embedder = {
      model: 'noting-model',
      embed: (text) => {
        seen.push(text);
        return Promise.resolve(ok({ model: 'noting-model', vector: [1] }));
      },
    };
    expect(await embedMissing(database, noting, signal)).toEqual(ok({ checked: 0, tokens: 0 }));
    await database
      .updateTable('memories')
      .set({ status: 'active' })
      .where('title', '=', 'Shipping')
      .execute();
    expect(await embedMissing(database, noting, signal)).toEqual(ok({ checked: 1, tokens: 0 }));
    expect(seen).toEqual(['Shipping\n\nA release waits for a green build']);
  });

  test('stops once the worker stops', async () => {
    expect(await embedMissing(database, embedder, AbortSignal.abort())).toEqual(
      ok({ checked: 0, tokens: 0 }),
    );
  });
});
