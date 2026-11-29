import { describe, expect, test } from 'bun:test';
import { loadRuns } from '#web/library/services/runs';
import { accepted, listItem, now, refused, routedClient } from '#tests/fixtures/runs';

const members = accepted({
  members: [{ email: 'lena@example.com', role: 'operator', lastSeenAt: null }],
  count: 1,
  nextCursor: null,
});

describe('loadRuns', () => {
  test('passes every filter in the address to the run list, and offers what the pickers need', async () => {
    const { client, asked } = routedClient((path) => {
      if (path.startsWith('/v1/members')) return members;
      return accepted({
        runs: [listItem()],
        nextCursor: '9',
        total: 120,
        counts: { all: 300, queued: 2, running: 3, waiting: 120, failed: 9 },
        projects: ['payments'],
      });
    });
    const load = await loadRuns(
      client,
      {
        tab: 'all',
        ticket: '',
        project: 'payments',
        startedBy: 'lena@example.com',
        stage: 'waiting',
        repository: 'acme/web',
        when: '30d',
        page: 3,
        size: 20,
      },
      now,
      'UTC',
    );
    const runs = asked.find((path) => path.startsWith('/v1/runs')) ?? '';
    expect(Object.fromEntries(new URL(runs, 'http://edgard.test').searchParams)).toEqual({
      phase: 'waiting',
      startedBy: 'lena@example.com',
      project: 'payments',
      repository: 'acme/web',
      since: '2026-10-29T10:00:00.000Z',
      offset: '40',
      limit: '20',
    });
    expect(load.runs).toMatchObject({
      state: 'loaded',
      result: {
        ok: true,
        value: { page: { index: 3, size: 20, total: 120 }, counts: { all: 300, waiting: 120 } },
      },
    });
    expect(load.choices.project).toEqual([{ value: 'payments', label: 'payments' }]);
    expect(load.choices.startedBy.map((choice) => choice.value)).toEqual([
      'me',
      'lena@example.com',
    ]);
    expect(load.notes).toEqual({});
  });

  test('a tab and a stage that cannot both match ask for no runs; refused members leave only Me, and Started by says so', async () => {
    const { client, asked } = routedClient(() => refused);
    const load = await loadRuns(
      client,
      { tab: 'running', ticket: '', stage: 'queued', page: 1, size: 50 },
      now,
      'UTC',
    );
    expect(asked.filter((path) => path.startsWith('/v1/runs'))).toEqual([]);
    expect(load.runs).toMatchObject({ state: 'loaded', result: { ok: true, value: { rows: [] } } });
    expect(load.choices.startedBy).toEqual([{ value: 'me', label: 'Me' }]);
    expect(load.notes).toEqual({
      startedBy: 'Other people didn’t load. Reload the page to try again.',
    });
  });

  test('a refused run list leaves Runs unavailable', async () => {
    const { client } = routedClient((path) => (path.startsWith('/v1/members') ? members : refused));
    const load = await loadRuns(client, { tab: 'all', ticket: '', page: 1, size: 50 }, now, 'UTC');
    expect(load.runs).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
  });
});
