import { describe, expect, test } from 'bun:test';
import { thread, runThread, now, zone, runId, other } from '#tests/fixtures/chat';
import { matchingThreads, threadListOf } from '#web/library/services/chat/threads';

describe('threadListOf', () => {
  test('pins the workspace thread and groups run threads under the day they last moved, each named by its ticket, and a second run of it by a count, never a piece of its id', () => {
    const page = {
      threads: [
        runThread('0195f0a0-0000-7000-8000-0000000000d2', runId, 'WEB-7', 'running'),
        thread(),
        {
          ...runThread('0195f0a0-0000-7000-8000-0000000000d3', other, 'WEB-7', 'succeeded'),
          updatedAt: '2026-11-27T22:40:00.000Z',
        },
      ],
      nextCursor: null,
    };
    expect(threadListOf(page, now, zone)).toEqual({
      list: {
        workspace: { last: 'What failed today?', time: '09:05' },
        days: [
          {
            label: 'Today',
            rows: [
              {
                ticket: 'WEB-7',
                run: runId,
                state: 'running',
                title: 'Fix the login page',
                line: 'Why?',
                time: '09:05',
              },
            ],
          },
          {
            label: 'Yesterday',
            rows: [
              {
                ticket: 'WEB-7-2',
                run: other,
                state: 'succeeded',
                title: 'Fix the login page',
                line: 'Why?',
                time: '22:40',
              },
            ],
          },
        ],
      },
      threadIds: {
        workspace: '0195f0a0-0000-7000-8000-0000000000d1',
        'WEB-7': '0195f0a0-0000-7000-8000-0000000000d2',
        'WEB-7-2': '0195f0a0-0000-7000-8000-0000000000d3',
      },
    });
  });

  test('puts a thread that moved late yesterday in UTC under Today in a zone where it was already today', () => {
    const late = {
      ...runThread('0195f0a0-0000-7000-8000-0000000000d2', runId, 'WEB-7', 'running'),
      updatedAt: '2026-11-27T23:30:00.000Z',
    };
    const shown = threadListOf({ threads: [late], nextCursor: null }, now, 'Europe/Paris');
    expect(shown.list.days.map((day) => [day.label, day.rows.map((row) => row.time)])).toEqual([
      ['Today', ['00:30']],
    ]);
  });

  test('shows a new person an empty workspace row and no run threads', () => {
    expect(threadListOf({ threads: [], nextCursor: null }, now, zone)).toEqual({
      list: { workspace: { last: 'Ask about your workspace', time: '' }, days: [] },
      threadIds: {},
    });
  });
});

describe('matchingThreads', () => {
  test('keeps the run threads that match the search, drops days left empty, and keeps the workspace thread pinned', () => {
    const shown = threadListOf(
      {
        threads: [
          thread(),
          runThread('0195f0a0-0000-7000-8000-0000000000d2', runId, 'WEB-7', 'running'),
          {
            ...runThread('0195f0a0-0000-7000-8000-0000000000d3', other, 'API-2', 'succeeded'),
            updatedAt: '2026-11-27T10:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
      now,
      zone,
    );
    const list = { state: 'loaded', result: { ok: true, value: shown.list } } as const;
    const found = matchingThreads(list, ' web-7 ');
    const rows = found.state === 'loaded' && found.result.ok ? found.result.value : undefined;
    expect([
      rows?.workspace.last,
      rows?.days.map((day) => [day.label, day.rows.map((row) => row.ticket)]),
    ]).toEqual(['What failed today?', [['Today', ['WEB-7']]]]);
  });
});
