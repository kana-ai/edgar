import { localScope } from '@edgar/access';
import { routes } from '@edgar/contracts';
import { err, ok, type Embedder } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createMemoriesAccept,
  createMemoriesCapture,
  createMemoriesSearch,
} from '../../src/handlers/memories';
import { contextOf, seedProject, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

await seedProject(database, 'alpha');
await seedProject(database, 'beta');
await seedProject(database, 'queue');

const access = {
  default_role: 'none',
  grants: [
    { email: 'ops@example.com', role: 'operator', project: 'alpha' },
    { email: 'ops@example.com', role: 'operator', project: 'queue' },
    { email: 'reader@example.com', role: 'viewer', project: 'alpha' },
    { email: 'admin@example.com', role: 'admin' },
  ],
} satisfies Parameters<typeof contextOf>[1];
const ops = await contextOf('ops@example.com', access);
const reader = await contextOf('reader@example.com', access);
const admin = await contextOf('admin@example.com', access);
const local = { scope: localScope(), signal: new AbortController().signal };
const release = 'test-release';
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
const search = createMemoriesSearch({ database, release });
const capture = createMemoriesCapture({ database, release });
const accept = createMemoriesAccept({ database });

/**
 * Captures a memory and returns its id, checked against the route's schema.
 * @param project The project's slug.
 * @param content The content.
 * @param context Who captures.
 * @returns The memory's id.
 */
async function captured(project: string, content: string, context = admin) {
  const answer = await capture(routes.memoriesCapture.input.parse({ project, content }), context);
  if (!answer.ok) throw new Error(`the capture failed: ${answer.error.code}`);
  return routes.memoriesCapture.output.parse(answer.value).memoryId;
}

/**
 * Accepts a memory as the admin and fails the test when that is refused.
 * @param memoryId The memory's id.
 * @returns Nothing.
 */
async function accepted(memoryId: string) {
  const answer = await accept({ memoryId }, admin);
  if (!answer.ok) throw new Error(`the accept failed: ${answer.error.code}`);
}

/**
 * Searches memory and returns the page, checked against the route's schema.
 * @param query The raw query.
 * @param context Who searches.
 * @returns The page.
 */
async function pageOf(query: Record<string, unknown>, context = reader) {
  const answer = await search(routes.memoriesSearch.input.parse(query), context);
  if (!answer.ok) throw new Error(`the search failed: ${answer.error.code}`);
  return routes.memoriesSearch.output.parse(answer.value);
}

/**
 * Names the code of each failed answer, and ok for each success.
 * @param answers The answers.
 * @returns The codes in order.
 */
function codesOf(answers: readonly ({ ok: true } | { ok: false; error: { code: string } })[]) {
  return answers.map((answer) => (answer.ok ? 'ok' : answer.error.code));
}

const deploy = await captured('alpha', 'Deploys need a green build\nRun the checks first.');
const rollback = await captured('alpha', 'Rollbacks need a green build too');
const hidden = await captured('beta', 'Beta deploys need a green build');
const pending = await captured('alpha', 'Pending deploys need a green build');
await accepted(deploy);
await accepted(rollback);
await accepted(hidden);

describe('memories search', () => {
  test('finds the accepted memory of visible projects only', async () => {
    const page = await pageOf({ q: 'green build' });
    expect(page.memories.map((memory) => memory.memoryId).toSorted()).toEqual(
      [deploy, rollback].toSorted(),
    );
    expect(page.memories[0]).toMatchObject({ scope: 'alpha', kind: 'fact', status: 'active' });
    expect(page).toMatchObject({ nextCursor: null, degraded: null });
    expect(page.memories.map((memory) => memory.memoryId)).not.toContain(pending);
  });

  test('pages by rank with the cursor, and filters by project', async () => {
    const first = await pageOf({ q: 'green build', limit: 1 }, admin);
    const second = await pageOf({ q: 'green build', limit: 1, cursor: first.nextCursor }, admin);
    expect([first.nextCursor, second.nextCursor]).toEqual(['1', '2']);
    expect(second.memories[0]?.memoryId).not.toBe(first.memories[0]?.memoryId);
    const beta = await pageOf({ q: 'green build', project: 'beta' }, admin);
    expect(beta.memories.map((memory) => memory.memoryId)).toEqual([hidden]);
    expect((await pageOf({ q: 'green build', project: 'beta' })).memories).toEqual([]);
  });

  test('says when it ran without the embedder', async () => {
    const answer = await createMemoriesSearch({ database, release, embedder: down })(
      routes.memoriesSearch.input.parse({ q: 'green build', project: 'alpha' }),
      reader,
    );
    expect(answer).toMatchObject({
      ok: true,
      value: { degraded: 'embedding_unavailable: error_embedding_unavailable' },
    });
  });

  test('embeds the search text once, whatever the number of projects', async () => {
    const texts: string[] = [];
    const embedder: Embedder = {
      model: 'fake-model',
      embed: (text) => {
        texts.push(text);
        return Promise.resolve(ok({ model: 'fake-model', vector: [1, 0] }));
      },
    };
    const query = routes.memoriesSearch.input.parse({ q: 'green build' });
    const answer = await createMemoriesSearch({ database, release, embedder })(query, admin);
    expect(answer).toMatchObject({ ok: true, value: { degraded: null } });
    expect(texts).toEqual(['green build']);
  });

  test('stops waiting for a slow embedder and searches by words', async () => {
    const slow: Embedder = {
      model: 'fake-model',
      embed: (_text, signal) =>
        new Promise((settle) => {
          signal.addEventListener('abort', () => {
            settle(down.embed('', signal));
          });
        }),
    };
    const query = routes.memoriesSearch.input.parse({ q: 'green build', project: 'alpha' });
    const answer = await createMemoriesSearch({ database, release, embedder: slow })(query, reader);
    expect(answer).toMatchObject({ ok: true, value: { memories: [{}, {}] } });
  });

  test('refuses a cursor no page gives, and passes a database failure through', async () => {
    const query = routes.memoriesSearch.input.parse({ q: 'build', cursor: '9'.repeat(40) });
    const failed = createMemoriesSearch({ database: unreachable, release });
    expect(
      codesOf([
        await search(query, reader),
        await failed(routes.memoriesSearch.input.parse({ q: 'build' }), reader),
      ]),
    ).toEqual(['error_cursor_invalid', 'error_database_unavailable']);
  });
});

describe('memories capture', () => {
  test('stores a proposed memory titled by its first line, with its tags and the member as actor', async () => {
    const content = 'Cache keys include the branch\nSo runs never share one.';
    const answer = await capture({ project: 'alpha', content, tags: ['cache'] }, ops);
    if (!answer.ok) throw new Error(`the capture failed: ${answer.error.code}`);
    expect(answer.value.status).toBe('proposed');
    const row = await database
      .selectFrom('memories')
      .select(['status', 'title', 'body', 'tags', 'actor', 'agent_id'])
      .where('id', '=', answer.value.memoryId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      status: 'proposed',
      title: 'Cache keys include the branch',
      body: content,
      tags: ['cache'],
      actor: { principal: 'member', id: ops.scope.key, release },
      agent_id: null,
    });
  });

  test('queues concurrent captures into a new scope instead of failing one on the revision', async () => {
    const answers = await Promise.all([
      capture({ project: 'queue', content: 'First note' }, ops),
      capture({ project: 'queue', content: 'Second note' }, ops),
    ]);
    expect(codesOf(answers)).toEqual(['ok', 'ok']);
  });

  test('refuses a viewer, a hidden or unknown project, a duplicate and an oversized body', async () => {
    const answers = await Promise.all([
      capture({ project: 'alpha', content: 'A viewer note' }, reader),
      capture({ project: 'beta', content: 'A hidden note' }, ops),
      capture({ project: 'gamma', content: 'An unknown note' }, admin),
      capture({ project: 'alpha', content: 'Rollbacks need a green build too' }, ops),
      capture({ project: 'alpha', content: '\xe9'.repeat(40_000) }, ops),
    ]);
    expect(codesOf(answers)).toEqual([
      'error_access_denied',
      'error_project_not_found',
      'error_project_not_found',
      'error_memory_duplicate',
      'error_memory_too_large',
    ]);
  });

  test('saves a memory without asking the embedder, so an outage never refuses one', async () => {
    const answer = await createMemoriesCapture({ database, release, embedder: down })(
      { project: 'alpha', content: 'Saved during an outage' },
      ops,
    );
    if (!answer.ok) throw new Error(`the capture failed: ${answer.error.code}`);
    const row = await database
      .selectFrom('memories')
      .select('embedding_model')
      .where('id', '=', answer.value.memoryId)
      .executeTakeFirstOrThrow();
    expect(row.embedding_model).toBeNull();
  });
});

describe('memories accept', () => {
  test('turns a proposed memory active, so search finds it, and refuses a second accept', async () => {
    const id = await captured('alpha', 'Accepted notes show up in search', ops);
    expect(await accept({ memoryId: id }, ops)).toEqual(ok({ memoryId: id, status: 'active' }));
    const found = await pageOf({ q: 'accepted notes', project: 'alpha' });
    expect(found.memories.map((memory) => memory.memoryId)).toContain(id);
    expect(codesOf([await accept({ memoryId: id }, ops)])).toEqual(['error_memory_not_proposed']);
  });

  test('hides other projects, refuses a viewer and the local socket, and passes a database failure through', async () => {
    const id = await captured('alpha', 'A note only an operator accepts', ops);
    const answers = await Promise.all([
      accept({ memoryId: '0195f0a0-0000-7000-8000-0000000000ff' }, ops),
      accept({ memoryId: hidden }, ops),
      accept({ memoryId: id }, reader),
      accept({ memoryId: id }, local),
      createMemoriesAccept({ database: unreachable })({ memoryId: id }, ops),
    ]);
    expect(codesOf(answers)).toEqual([
      'error_memory_not_found',
      'error_memory_not_found',
      'error_access_denied',
      'error_access_local_decision',
      'error_database_unavailable',
    ]);
  });
});
