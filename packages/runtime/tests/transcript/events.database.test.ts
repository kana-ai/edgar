import { afterAll, describe, expect, test } from 'bun:test';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyText, runtimeFailure } from '../../src/port/failure';
import { writeEvent, type TranscriptTarget } from '../../src/transcript/events';
import { redactor } from '../../src/transcript/redact';
import { spillLimit } from '../../src/transcript/spill';

const fresh = await freshDatabase();
const database = fresh.database;
const runFolder = await mkdtemp(join(tmpdir(), 'edgar-transcript-'));
const sentinel = 'sentinel-credential-7f3a9c';

afterAll(async () => {
  await fresh.drop();
  await rm(runFolder, { recursive: true, force: true });
});

const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();
const run = await database
  .insertInto('runs')
  .values({
    project_id: project.id,
    workflow: 'card',
    workflow_fingerprint: 'f',
    release: 'r1',
    trigger_key: 't1',
    title: 'Card',
    budget_micro_usd: 0,
    deadline_at: new Date(Date.now() + 3_600_000),
    settings: jsonb({}),
    input: jsonb({}),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const step = await database
  .insertInto('steps')
  .values({
    run_id: run.id,
    name: 'implement',
    seq: 1,
    stage: 1,
    kind: 'agent',
    display: 'model',
    max_attempts: 1,
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const session = await database
  .insertInto('sessions')
  .values({
    run_id: run.id,
    step_id: step.id,
    runtime: 'edgar',
    model: 'claude-sonnet-5-5',
    prefix_sha256: Buffer.alloc(32),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();

const target: TranscriptTarget = {
  database,
  sessionId: session.id,
  runId: run.id,
  stepId: step.id,
  runFolder,
  redact: redactor([sentinel]),
};

describe('writeEvent', () => {
  test('writes every event through one function, numbered in order and redacted', async () => {
    const written = [
      await writeEvent(target, { type: 'model.text', text: `the key is ${sentinel}` }),
      await writeEvent(
        target,
        { type: 'tool.result', callId: 'c1', status: 'ok', artifact: null },
        `small ${sentinel}`,
      ),
    ];
    const rows = await database
      .selectFrom('session_events')
      .select(['n', 'type', 'data'])
      .where('session_id', '=', session.id)
      .where(
        'n',
        'in',
        written.map((result) => (result.ok ? result.value : 0)),
      )
      .orderBy('n')
      .execute();
    expect(rows.map((row) => row.type)).toEqual(['model.text', 'tool.result']);
    expect(rows.map((row) => row.data)).toEqual([
      { text: 'the key is [redacted]' },
      { callId: 'c1', status: 'ok', artifact: null, output: 'small [redacted]' },
    ]);
    expect(rows[1]?.n).toBe((rows[0]?.n ?? 0) + 1);
  });

  test('journals output holding a NUL character or half a character instead of failing the turn', async () => {
    const written = await writeEvent(
      target,
      { type: 'tool.result', callId: 'c9', status: 'ok', artifact: null },
      'before\u0000after \ud83d',
    );
    const rows = await database
      .selectFrom('session_events')
      .select('data')
      .where('session_id', '=', session.id)
      .where('n', '=', written.ok ? written.value : 0)
      .execute();
    expect(rows.map((row) => row.data)).toEqual([
      { callId: 'c9', status: 'ok', artifact: null, output: 'beforeafter \ufffd' },
    ]);
  });

  test("journals a failed tool's excerpt and a failure's vendor text, redacted with the session's secrets", async () => {
    const written = [
      await writeEvent(target, {
        type: 'tool.result',
        callId: 'c3',
        status: 'error',
        artifact: null,
        excerpt: `permission denied for ${sentinel}`,
      }),
      await writeEvent(target, {
        type: 'turn.ended',
        outcome: 'failed',
        failure: classifyText('claude-code', 'turn', [], `api_error: boom ${sentinel}`),
      }),
    ];
    const rows = await database
      .selectFrom('session_events')
      .select('data')
      .where('session_id', '=', session.id)
      .where(
        'n',
        'in',
        written.map((result) => (result.ok ? result.value : 0)),
      )
      .orderBy('n')
      .execute();
    expect(rows.map((row) => row.data)).toEqual([
      {
        callId: 'c3',
        status: 'error',
        artifact: null,
        excerpt: 'permission denied for [redacted]',
      },
      {
        outcome: 'failed',
        failure: {
          code: 'error_runtime_unexpected',
          kind: 'internal',
          message:
            'claude-code failed in a way Edgar does not classify. claude-code said: api_error: boom [redacted]',
          retry: 'permanent',
          progress: 'bad_answer',
        },
      },
    ]);
  });

  test('spills a large output to an artifact and journals only its path', async () => {
    const output = `${sentinel} ${'z'.repeat(spillLimit)}`;
    const written = await writeEvent(
      target,
      { type: 'tool.result', callId: 'c2', status: 'ok', artifact: null },
      output,
    );
    const row = await database
      .selectFrom('session_events')
      .select('data')
      .where('session_id', '=', session.id)
      .where('n', '=', written.ok ? written.value : 0)
      .executeTakeFirstOrThrow();
    const artifact = await database
      .selectFrom('artifacts')
      .selectAll()
      .where('run_id', '=', run.id)
      .executeTakeFirstOrThrow();
    expect(row.data).toEqual({
      callId: 'c2',
      status: 'ok',
      artifact: artifact.id,
      path: artifact.path,
    });
    expect(artifact).toMatchObject({
      step_id: step.id,
      kind: 'file',
      bytes: Buffer.byteLength(output) - sentinel.length + 10,
    });
    expect((await readFile(join(runFolder, artifact.path), 'utf8')).includes(sentinel)).toBe(false);
  });

  test('numbers concurrent writes of one session without a collision', async () => {
    const own = await database
      .insertInto('sessions')
      .values({
        run_id: run.id,
        step_id: step.id,
        runtime: 'edgar',
        model: 'claude-sonnet-5-5',
        prefix_sha256: Buffer.alloc(32),
        definition_sha256: Buffer.alloc(32),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const written = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        writeEvent({ ...target, sessionId: own.id }, { type: 'model.text', text: `part ${index}` }),
      ),
    );
    expect(
      written.map((result) => (result.ok ? result.value : 0)).toSorted((a, b) => a - b),
    ).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
  });

  test('journals a turn failure by its code and facts, never its cause', async () => {
    const failure = runtimeFailure('error_runtime_overloaded', {
      runtime: 'edgar',
      operation: 'messages',
      retry: 'temporary',
      progress: 'refused',
      vendorCode: '529',
      cause: new Error(`upstream said ${sentinel}`),
    });
    const written = await writeEvent(target, { type: 'turn.ended', outcome: 'failed', failure });
    const row = await database
      .selectFrom('session_events')
      .select('data')
      .where('session_id', '=', session.id)
      .where('n', '=', written.ok ? written.value : 0)
      .executeTakeFirstOrThrow();
    expect(row.data).toEqual({
      outcome: 'failed',
      failure: {
        code: 'error_runtime_overloaded',
        kind: failure.kind,
        message: failure.message,
        retry: 'temporary',
        progress: 'refused',
      },
    });
  });
});
