import { afterAll, describe, expect, test } from 'bun:test';
import { memoryId, projectId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, race } from '@edgar/database/harness';
import { agentId } from '../../src/definitions/names';
import { recallMemories } from '../../src/memory/recall';
import {
  acceptMemory,
  captureMemory,
  writeCapture,
  type CaptureInput,
} from '../../src/memory/slots';

const fresh = await freshDatabase();
const database = fresh.database;
const signal = new AbortController().signal;

afterAll(fresh.drop);

/**
 * Inserts a project for one test.
 * @param slug The project's slug.
 * @returns The project's id.
 */
async function project(slug: string) {
  const row = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'd' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return projectId.parse(row.id);
}

const agentRow = await database
  .insertInto('agents')
  .values({
    name: 'assistant',
    kind: 'permanent',
    definition_path: 'agents/assistant/AGENT.md',
    definition: jsonb({}),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const assistant = agentId.parse(agentRow.id);
const missing = memoryId.parse('0193a5b0-7c1e-7d3a-9f00-2b6c8e4d1a55');

/**
 * Builds an entry to capture.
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
    actor: { principal: 'member', id: 'm', release: 'test' },
    sourceRunId: null,
  };
}

describe('memory slots', () => {
  test('two captures at the same revision race: one wins, the other gets a revision conflict', async () => {
    const scope = { projectId: await project('race'), agentId: null };
    const results = await race(
      database,
      async (open, meet) => {
        await meet();
        return writeCapture(open, scope, entry('One', 'first'), 0);
      },
      async (open, meet) => {
        await meet();
        return writeCapture(open, scope, entry('Two', 'second'), 0);
      },
    );
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code)).toSorted()).toEqual([
      'error_memory_revision_conflict',
      'ok',
    ]);
  });

  test('a full scope refuses instead of trimming', async () => {
    const scope = { projectId: await project('caps'), agentId: null };
    const limits = { entries: 1, bytes: 1000 };
    const first = await captureMemory(database, scope, entry('One', 'kept'), 0, { signal, limits });
    const second = await captureMemory(database, scope, entry('Two', 'refused'), 1, {
      signal,
      limits,
    });
    const kept = await database
      .selectFrom('memories')
      .select('title')
      .where('project_id', '=', scope.projectId)
      .execute();
    expect([first.ok, second.ok ? 'ok' : second.error.code]).toEqual([
      true,
      'error_memory_scope_full',
    ]);
    expect(kept).toEqual([{ title: 'One' }]);
  });

  test('project memory is proposed and recalled only once accepted; agent memory is active at once', async () => {
    const id = await project('accept');
    const projectScope = { projectId: id, agentId: null };
    const agentScope = { projectId: id, agentId: assistant };
    const proposed = await captureMemory(
      database,
      projectScope,
      entry('Deploys', 'Deploys need a person'),
      0,
      { signal },
    );
    const own = await captureMemory(
      database,
      agentScope,
      entry('Habit', 'Deploys are checked twice'),
      0,
      { signal },
    );
    const before = await recallMemories(database, agentScope, 'deploys', { signal });
    const accepted = await transaction(database, (open) =>
      acceptMemory(open, id, proposed.ok ? proposed.value.id : missing),
    );
    const after = await recallMemories(database, agentScope, 'deploys', { signal });
    const again = await transaction(database, (open) =>
      acceptMemory(open, id, proposed.ok ? proposed.value.id : missing),
    );
    expect([proposed, own].map((result) => (result.ok ? result.value.status : ''))).toEqual([
      'proposed',
      'active',
    ]);
    expect(before.ok ? before.value.entries.map((memory) => memory.title) : []).toEqual(['Habit']);
    expect(accepted.ok).toBe(true);
    expect(after.ok ? after.value.entries.map((memory) => memory.title).toSorted() : []).toEqual([
      'Deploys',
      'Habit',
    ]);
    expect(again).toMatchObject({ ok: false, error: { code: 'error_memory_not_proposed' } });
  });

  test('the same content twice in a scope is a duplicate, and an unknown entry cannot be accepted', async () => {
    const id = await project('duplicate');
    const scope = { projectId: id, agentId: null };
    await captureMemory(database, scope, entry('Same', 'same text'), 0, { signal });
    const duplicate = await captureMemory(database, scope, entry('Same', 'same text'), 1, {
      signal,
    });
    const unknown = await transaction(database, (open) => acceptMemory(open, id, missing));
    expect(duplicate).toMatchObject({ ok: false, error: { code: 'error_memory_duplicate' } });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'error_memory_not_found' } });
  });
});
