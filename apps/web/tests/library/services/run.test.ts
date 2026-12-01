import { describe, expect, test } from 'bun:test';
import { Changes } from '@edgar/contracts';
import { refusalCauses } from '#web/library/rules/outcome';
import { loadDiff, loadRun, loadTurns } from '#web/library/services/run';
import {
  accepted,
  checks,
  detail,
  diff,
  now,
  refused,
  routedClient,
  listItem,
  runId,
  runPage as listPage,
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
    [`${base}/screenshots`]: { images: [] },
  };
  const part = parts[path];
  return part === undefined ? refused : accepted(part);
}

describe('loadRun', () => {
  test('asks for the run, its five parts and only the file the Changes tab opens on, and keeps the transcript cursor', async () => {
    const { client, asked } = routedClient(runPage);
    const load = await loadRun(client, runId, false, undefined, now, 'UTC');
    expect(asked).toEqual([
      base,
      `${base}/timeline`,
      `${base}/checks`,
      `${base}/changes`,
      `${base}/transcript`,
      `${base}/screenshots`,
      `${base}/diffs?path=src%2Ffile-1.ts`,
    ]);
    expect(load).toMatchObject({ kind: 'page', turnsCursor: '7' });
  });
});

describe('loadRun when a part fails', () => {
  test('marks each refused tab failed with the cause its own refusal code names', async () => {
    const internal = {
      body: {
        ok: false,
        error: { code: 'unavailable', message: 'Edgar hit an internal error.', errorId: 'e-1' },
      },
      status: 500,
    };
    const { client } = routedClient((path) => {
      if (path === `${base}/checks`) return refused;
      if (path === `${base}/changes`) return internal;
      return runPage(path);
    });
    const load = await loadRun(client, runId, false, undefined, now, 'UTC');
    expect(load).toMatchObject({
      kind: 'page',
      run: {
        result: {
          ok: true,
          value: {
            failed: [
              { tab: 'checks', cause: refusalCauses.not_permitted },
              { tab: 'changes', cause: refusalCauses.unavailable },
            ],
          },
        },
      },
    });
  });
});

describe('loadRun with its history', () => {
  test('counts and adds up every run of the ticket, past the first page', async () => {
    const run = (id: string, costCents: number) =>
      listItem({ runId: `00000000-0000-4000-8000-00000000000${id}`, costCents });
    const { client } = routedClient((path) => {
      if (path === '/v1/runs?ticket=OCT-12&limit=200') {
        return accepted(listPage([run('a', 100), run('b', 200)], '9'));
      }
      if (path === '/v1/runs?ticket=OCT-12&cursor=9&limit=200') {
        return accepted(listPage([run('c', 300)]));
      }
      return runPage(path);
    });
    const load = await loadRun(client, runId, true, undefined, now, 'UTC');
    const history = load.kind === 'page' ? load.history : undefined;
    expect(history !== undefined && 'title' in history ? history.title : undefined).toBe(
      '3 runs · $6.00 in all',
    );
  });
});

describe('loadRun when its history fails', () => {
  test('hands the panel the ticket to name, so it says the history did not load', async () => {
    const { client } = routedClient((path) =>
      path.startsWith('/v1/runs?ticket=') ? refused : runPage(path),
    );
    const load = await loadRun(client, runId, true, undefined, now, 'UTC');
    expect(load).toMatchObject({ kind: 'page', history: { unloaded: 'OCT-12' } });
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
