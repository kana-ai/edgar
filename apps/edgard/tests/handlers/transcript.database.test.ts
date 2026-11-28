import { freshDatabase } from '@edgar/database/harness';
import { jsonb } from '@edgar/database';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunsTranscript } from '../../src/handlers/transcript';
import { contextOf, seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const runsRoot = await mkdtemp(join(tmpdir(), 'edgar-runs-'));
const outside = await mkdtemp(join(tmpdir(), 'edgar-outside-'));

afterAll(async () => {
  await rm(runsRoot, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
  await fresh.drop();
});

const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const run = await seedRun(database, alpha, { status: 'running' });
const hidden = await seedRun(database, beta, { status: 'running' });
const plan = await seedStep(database, run, { name: 'plan', seq: 1, stage: 0 });
const build = await seedStep(database, run, { name: 'build', seq: 2, stage: 1 });

/**
 * Opens a session of a step.
 * @param step The step.
 * @param openedAt When it opened.
 * @returns The session id.
 */
async function seedSession(step: string, openedAt: Date): Promise<string> {
  const row = await database
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime: 'claude-code',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
      opened_at: openedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const key = `ghp_${'k'.repeat(36)}`;
const first = await seedSession(plan, new Date('2026-01-01T10:00:00Z'));
const second = await seedSession(build, new Date('2026-01-01T11:00:00Z'));
await mkdir(join(runsRoot, run, 'artifacts'), { recursive: true });
await writeFile(join(runsRoot, run, 'artifacts', 'big'), `spilled ${key}`);
await writeFile(join(outside, 'secret'), 'not yours');
await symlink(join(outside, 'secret'), join(runsRoot, run, 'artifacts', 'escape'));
const events = [
  { n: 1, type: 'model.text', data: { text: `I will read it. ${key}` } },
  { n: 2, type: 'tool.requested', data: { callId: 'c1', tool: 'read_file', summary: 'src/a.ts' } },
  { n: 3, type: 'tool.result', data: { callId: 'c1', status: 'ok', output: 'file body' } },
  { n: 4, type: 'tool.requested', data: { callId: 'c2', tool: 'bash' } },
  { n: 5, type: 'tool.result', data: { callId: 'c2', status: 'error', path: 'artifacts/big' } },
  { n: 6, type: 'tool.result', data: { callId: 'c3', status: 'ok', path: 'artifacts/escape' } },
  { n: 7, type: 'usage', data: { requestKey: 'r1' } },
] as const;
await database
  .insertInto('session_events')
  .values(
    events.map((event) => ({
      session_id: first,
      n: event.n,
      type: event.type,
      data: jsonb(event.data),
      at: new Date(Date.UTC(2026, 0, 1, 10, 0, event.n * 2)),
    })),
  )
  .execute();
await database
  .insertInto('session_events')
  .values(
    Array.from({ length: 51 }, (_, index) => ({
      session_id: second,
      n: index + 1,
      type: 'model.text' as const,
      data: jsonb({ text: `line ${index + 1}` }),
    })),
  )
  .execute();
const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const transcript = createRunsTranscript({ database, runsRoot });

describe('runsTranscript', () => {
  test('answers model and tool turns oldest first, with tool names, spilled outputs and key shapes redacted', async () => {
    const page = await transcript({ runId: run }, viewer);
    const turns = page.ok ? page.value.turns.slice(0, 4) : [];
    expect(
      turns.map(({ kind, who, stage, text, truncated }) => ({ kind, who, stage, text, truncated })),
    ).toEqual([
      {
        kind: 'model',
        who: 'claude-code',
        stage: 'plan',
        text: 'I will read it. [redacted]',
        truncated: false,
      },
      { kind: 'tool', who: 'read_file', stage: 'plan', text: 'file body', truncated: false },
      { kind: 'tool', who: 'bash', stage: 'plan', text: 'spilled [redacted]', truncated: false },
      { kind: 'tool', who: 'tool', stage: 'plan', text: '[output unavailable]', truncated: false },
    ]);
  });

  test('a tool turn says how its call ended and how long it ran; a call never requested has no duration', async () => {
    const page = await transcript({ runId: run }, viewer);
    const turns = page.ok ? page.value.turns.slice(1, 4) : [];
    expect(turns.map(({ outcome, durationMs }) => ({ outcome, durationMs }))).toEqual([
      { outcome: 'ok', durationMs: 2000 },
      { outcome: 'error', durationMs: 2000 },
      { outcome: 'ok', durationMs: undefined },
    ]);
  });

  test('a tool turn passes on the summary its call was requested with; an older call without one has none', async () => {
    const page = await transcript({ runId: run }, viewer);
    const turns = page.ok ? page.value.turns.slice(1, 3) : [];
    expect(turns.map(({ who, summary }) => ({ who, summary }))).toEqual([
      { who: 'read_file', summary: 'src/a.ts' },
      { who: 'bash', summary: undefined },
    ]);
  });

  test('pages 50 turns at a time, and the cursor reads on from the last', async () => {
    const page = await transcript({ runId: run }, viewer);
    const cursor = page.ok ? (page.value.nextCursor ?? undefined) : undefined;
    const next = await transcript(
      { runId: run, ...(cursor === undefined ? {} : { cursor }) },
      viewer,
    );
    expect({
      first: page.ok ? page.value.turns.length : 0,
      second: next.ok ? next.value.turns.map((turn) => turn.text) : [],
      end: next.ok ? next.value.nextCursor : 'none',
    }).toEqual({
      first: 50,
      second: ['line 47', 'line 48', 'line 49', 'line 50', 'line 51'],
      end: null,
    });
  });

  test('refuses a run the member cannot see, and a cursor no page gave', async () => {
    const answers = [
      await transcript({ runId: hidden }, viewer),
      await transcript({ runId: run, cursor: '123' }, viewer),
    ];
    expect(answers.map((answer) => (answer.ok ? 'ok' : answer.error.code))).toEqual([
      'error_run_not_found',
      'error_cursor_invalid',
    ]);
  });
});
