import { describe, expect, test } from 'bun:test';
import { loadHome } from '#web/library/services/home';
import {
  accepted,
  listItem,
  now,
  refused,
  routedClient,
  runId,
  runPage,
} from '#tests/fixtures/runs';

const page = (runs: readonly unknown[], nextCursor: string | null = null) =>
  accepted(runPage(runs, nextCursor));

const counted = (runs: readonly unknown[], extra: Record<string, unknown>) =>
  accepted({ ...runPage(runs), ...extra });

describe('loadHome', () => {
  test('reads the first page of each group, everyone’s and the person’s, never a whole list', async () => {
    const { client, asked } = routedClient((path) => {
      if (path === '/v1/runs?phase=waiting&limit=20') {
        return page([listItem({ state: 'waiting', needs: 'question' })], '9');
      }
      if (path === '/v1/runs?phase=running&startedBy=me&limit=20') return page([listItem()]);
      if (path === '/v1/runs?phase=waiting&startedBy=me&limit=20') {
        return counted([], { counts: { all: 80, queued: 2, running: 61, waiting: 0, failed: 17 } });
      }
      return path.startsWith('/v1/runs') ? page([]) : refused;
    });
    const home = await loadHome(client, {}, now, 'UTC');
    expect(asked.filter((path) => path.startsWith('/v1/runs')).toSorted()).toEqual([
      '/v1/runs?phase=queued&limit=20',
      '/v1/runs?phase=queued&startedBy=me&limit=20',
      '/v1/runs?phase=running&limit=20',
      '/v1/runs?phase=running&startedBy=me&limit=20',
      '/v1/runs?phase=waiting&limit=20',
      '/v1/runs?phase=waiting&startedBy=me&limit=20',
    ]);
    expect(home.home).toMatchObject({
      state: 'loaded',
      result: { ok: true, value: { more: { waiting: true, running: false, queued: false } } },
    });
    expect(home.mine?.running.map((item) => item.key)).toEqual([runId]);
    expect(home.mineCount).toBe(63);
    expect(home.spend).toEqual({ today: '—' });
  });

  test('a refused group leaves Home unavailable, and a person with no open runs has no count', async () => {
    const { client } = routedClient((path) =>
      path === '/v1/runs?phase=running&limit=20' || !path.startsWith('/v1/runs')
        ? refused
        : page([]),
    );
    const home = await loadHome(client, {}, now, 'UTC');
    expect(home.home).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
    expect(home.mineCount).toBeUndefined();
  });

  test('a project in the address reads only that project, and the menu offers it with every project seen', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/runs') ? counted([], { projects: ['payments', 'platform'] }) : refused,
    );
    const home = await loadHome(client, { project: 'web' }, now, 'UTC');
    expect(asked.filter((path) => path.startsWith('/v1/runs')).toSorted()).toEqual([
      '/v1/runs?phase=queued&project=web&limit=20',
      '/v1/runs?phase=queued&startedBy=me&project=web&limit=20',
      '/v1/runs?phase=running&project=web&limit=20',
      '/v1/runs?phase=running&startedBy=me&project=web&limit=20',
      '/v1/runs?phase=waiting&project=web&limit=20',
      '/v1/runs?phase=waiting&startedBy=me&project=web&limit=20',
    ]);
    expect(home.project).toBe('web');
    expect(home.projects).toEqual(['web', 'payments', 'platform']);
  });
});
