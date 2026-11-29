import { describe, expect, test } from 'bun:test';
import { Changes } from '@edgar/contracts';
import { loadDiff, loadRun, loadTurns } from '#web/library/services/run';
import {
  accepted,
  checks,
  detail,
  diff,
  now,
  refused,
  routedClient,
  runId,
  timeline,
  transcript,
} from '#tests/fixtures/runs';

const base = `/v1/runs/${runId}`;

const many = Changes.parse({
  truncated: false,
  files: Array.from({ length: 25 }, (_, index) => ({
    path: `src/file-${index + 1}.ts`,
    added: 1,
    removed: 0,
  })),
});

/**
 * Answers every part of the run page.
 * @param path The path and query asked for.
 * @returns The answer.
 */
function runPage(path: string) {
  if (path.startsWith(`${base}/diffs`)) {
    const asked = new URL(path, 'http://edgard.test').searchParams.get('path') ?? '';
    return accepted({ ...diff, path: asked });
  }
  const parts: Readonly<Record<string, unknown>> = {
    [base]: detail(),
    [`${base}/timeline`]: timeline(),
    [`${base}/checks`]: checks,
    [`${base}/changes`]: many,
    [`${base}/transcript`]: { ...transcript, nextCursor: '7' },
  };
  const part = parts[path];
  return part === undefined ? refused : accepted(part);
}

describe('loadRun', () => {
  test('fetches the lines of the first 20 changed files only, and keeps the transcript cursor', async () => {
    const { client, asked } = routedClient(runPage);
    const load = await loadRun(client, runId, false, undefined, now, 'UTC');
    expect(asked.filter((path) => path.includes('/diffs')).length).toBe(20);
    expect(load).toMatchObject({ kind: 'page', turnsCursor: '7' });
  });
});

describe('loadRun when a part fails', () => {
  test('marks the tab whose part was refused as failed, not empty', async () => {
    const { client } = routedClient((path) =>
      path === `${base}/checks` ? refused : runPage(path),
    );
    const load = await loadRun(client, runId, false, undefined, now, 'UTC');
    expect(load).toMatchObject({
      kind: 'page',
      run: { result: { ok: true, value: { failed: ['checks'] } } },
    });
  });
});

describe('loadTurns', () => {
  test('reads the page after a cursor, with clocks in the zone', async () => {
    const { client, asked } = routedClient(() => accepted(transcript));
    const page = await loadTurns(client, runId, '7', 'Europe/Paris');
    expect(asked).toEqual([`${base}/transcript?cursor=7`]);
    expect(page).toEqual({
      ok: true,
      turns: [
        {
          id: 'turn-1',
          kind: 'model',
          who: 'Claude Code',
          stage: 'Implement',
          text: 'I added the button.',
          time: '10:45:00',
        },
      ],
      nextCursor: null,
    });
  });

  test('hands back the server’s sentence when refused', async () => {
    const { client } = routedClient(() => refused);
    expect(await loadTurns(client, runId, '7', 'UTC')).toEqual({
      ok: false,
      message: 'You may not read this.',
    });
  });
});

describe('loadDiff', () => {
  test('reads the lines of one file', async () => {
    const { client, asked } = routedClient(() => accepted(diff));
    expect(await loadDiff(client, runId, 'src/export.ts')).toEqual({ ok: true, lines: diff.lines });
    expect(asked).toEqual([`${base}/diffs?path=src%2Fexport.ts`]);
  });

  test('hands back the server’s sentence when refused', async () => {
    const { client } = routedClient(() => refused);
    expect(await loadDiff(client, runId, 'src/export.ts')).toEqual({
      ok: false,
      message: 'You may not read this.',
    });
  });
});
