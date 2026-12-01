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
      if (path === '/v1/runs?phase=waiting&limit=10') {
        return page([listItem({ state: 'waiting', needs: 'question' })], '9');
      }
      if (path === '/v1/runs?phase=running&startedBy=me&limit=10') return page([listItem()]);
      if (path === '/v1/runs?phase=waiting&startedBy=me&limit=10') {
        return counted([], { counts: { all: 80, queued: 2, running: 61, waiting: 0, failed: 17 } });
      }
      return path.startsWith('/v1/runs') ? page([]) : refused;
    });
    const home = await loadHome(client, {}, now, 'UTC', true);
    expect(asked.filter((path) => path.startsWith('/v1/runs')).toSorted()).toEqual([
      '/v1/runs?phase=finished&finishedSince=2026-11-28T00%3A00%3A00.000Z&limit=10',
      '/v1/runs?phase=finished&startedBy=me&finishedSince=2026-11-28T00%3A00%3A00.000Z&limit=10',
      '/v1/runs?phase=queued&limit=10',
      '/v1/runs?phase=queued&startedBy=me&limit=10',
      '/v1/runs?phase=running&limit=10',
      '/v1/runs?phase=running&startedBy=me&limit=10',
      '/v1/runs?phase=waiting&limit=10',
      '/v1/runs?phase=waiting&startedBy=me&limit=10',
    ]);
    expect(home.home).toMatchObject({
      state: 'loaded',
      result: { ok: true, value: { more: { waiting: true, running: false, queued: false } } },
    });
    expect(home.mine?.running.map((item) => item.key)).toEqual([runId]);
    expect(home.mineCount).toBe(63);
    expect(home.spend).toEqual({ today: '—' });
    expect(home.home).toMatchObject({
      result: { value: { finished: { cost: 'Spend didn’t load' } } },
    });
  });

  test('reads today’s spend of the project shown, in the display zone, and shows none under the person’s own runs', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/usage')
        ? accepted({ rows: [], count: 0, totalCents: 1250, nextCursor: null })
        : page([]),
    );
    const home = await loadHome(client, { project: 'web' }, now, 'Europe/Paris', true);
    expect(asked.filter((path) => path.startsWith('/v1/usage'))).toEqual([
      '/v1/usage?from=2026-11-28&to=2026-11-28&project=web&zone=Europe%2FParis&by=day&limit=50',
    ]);
    expect([
      home.spend,
      home.home.state === 'loaded' && home.home.result.ok
        ? home.home.result.value.finished.cost
        : undefined,
      home.mine?.finished.cost,
    ]).toEqual([{ today: '$12.50' }, 'Est. $12.50 spent today', '']);
  });

  test('never asks a person who may not see costs for spend, and shows them none', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/usage')
        ? accepted({ rows: [], count: 0, totalCents: 1250, nextCursor: null })
        : page([]),
    );
    const home = await loadHome(client, { project: 'web' }, now, 'UTC', false);
    expect([
      asked.filter((path) => path.startsWith('/v1/usage')),
      home.spend,
      home.home.state === 'loaded' && home.home.result.ok
        ? home.home.result.value.finished.cost
        : undefined,
    ]).toEqual([[], undefined, '']);
  });

  test('a refused group leaves Home unavailable, and a person with no open runs has no count', async () => {
    const { client } = routedClient((path) =>
      path === '/v1/runs?phase=running&limit=10' || !path.startsWith('/v1/runs')
        ? refused
        : page([]),
    );
    const home = await loadHome(client, {}, now, 'UTC', true);
    expect(home.home).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
    expect(home.mineCount).toBeUndefined();
  });

  test('a project in the address reads only that project, and the menu offers it with every project seen', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/runs') ? counted([], { projects: ['payments', 'platform'] }) : refused,
    );
    const home = await loadHome(client, { project: 'web' }, now, 'UTC', true);
    expect(asked.filter((path) => path.startsWith('/v1/runs')).toSorted()).toEqual([
      '/v1/runs?phase=finished&project=web&finishedSince=2026-11-28T00%3A00%3A00.000Z&limit=10',
      '/v1/runs?phase=finished&startedBy=me&project=web&finishedSince=2026-11-28T00%3A00%3A00.000Z&limit=10',
      '/v1/runs?phase=queued&project=web&limit=10',
      '/v1/runs?phase=queued&startedBy=me&project=web&limit=10',
      '/v1/runs?phase=running&project=web&limit=10',
      '/v1/runs?phase=running&startedBy=me&project=web&limit=10',
      '/v1/runs?phase=waiting&project=web&limit=10',
      '/v1/runs?phase=waiting&startedBy=me&project=web&limit=10',
    ]);
    expect(home.project).toBe('web');
    expect(home.projects).toEqual(['web', 'payments', 'platform']);
  });
});
