import { err, ok, projectId, type Embedder } from '@edgar/core';
import { captureMemory } from '@edgar/agents';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, expect, test } from 'bun:test';
import { embeddingLoop } from '../../src/process/embedding';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

test('asks the embedder for an accepted memory, says why it failed, logs the tokens once it works, and ends when stopped', async () => {
  const row = await database
    .insertInto('projects')
    .values({ slug: 'loop', name: 'loop', path: 'projects/loop', config_digest: 'd' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const captured = await captureMemory(
    database,
    { projectId: projectId.parse(row.id), agentId: null },
    {
      kind: 'fact',
      title: 'Note',
      body: 'Text',
      tags: [],
      actor: { principal: 'system', id: 's', release: 'test' },
      sourceRunId: null,
    },
    0,
    { signal: new AbortController().signal },
  );
  expect(captured.ok).toBe(true);
  await database.updateTable('memories').set({ status: 'active' }).execute();
  const stopping = new AbortController();
  const lines: unknown[] = [];
  const down: Embedder = {
    model: 'fake-model',
    embed: () =>
      Promise.resolve(
        err({
          code: 'error_embedding_quota',
          kind: 'rejected',
          message: 'No quota left.',
          fix: 'Add credit.',
          retry: 'permanent',
          progress: 'refused',
          provider: 'fake',
          operation: 'embed',
          target: 'fake-model',
          vendorCode: undefined,
          cause: undefined,
        }),
      ),
  };
  const log = (level: string, text: string, fields?: unknown): void => {
    lines.push([level, text, fields]);
    stopping.abort();
  };
  await embeddingLoop(database, down, stopping.signal, { log });
  expect(lines).toEqual([
    ['warn', 'memory not embedded', { code: 'error_embedding_quota', reason: 'No quota left.' }],
  ]);
  await embeddingLoop(database, undefined, new AbortController().signal, { log });
  expect(lines).toHaveLength(1);

  const again = new AbortController();
  lines.length = 0;
  const up: Embedder = {
    model: 'fake-model',
    embed: () => Promise.resolve(ok({ model: 'fake-model', vector: [1], tokens: 5 })),
  };
  const logged = (level: string, text: string, fields?: unknown): void => {
    lines.push([level, text, fields]);
    again.abort();
  };
  await embeddingLoop(database, up, again.signal, { log: logged });
  expect(lines).toEqual([['info', 'embeddings watched', { checked: 1, tokens: 5 }]]);
});
