import { describe, expect, test } from 'bun:test';
import { loadReleases } from '#web/library/services/releases';
import { accepted, now, refused, routedClient, runPage } from '#tests/fixtures/runs';
import { releasePage } from '#tests/fixtures/releases';

const projects = accepted({ ...runPage([]), projects: ['payments', 'web'] });

/**
 * Answers the run list with the projects, and the releases with one page of one release.
 * @param path The path asked for.
 * @returns The body and status.
 */
function answer(path: string) {
  if (path.startsWith('/v1/runs')) return projects;
  return accepted(releasePage([{}], path.includes('cursor=') ? null : '7'));
}

describe('loadReleases', () => {
  test('reads every page of the project in the address and offers every project', async () => {
    const { client, asked } = routedClient(answer);
    const load = await loadReleases(client, { project: 'web' }, now, 'UTC');
    const releases = asked.filter((path) => path.startsWith('/v1/releases'));
    expect(
      releases.map((path) => Object.fromEntries(new URL(path, 'http://edgard.test').searchParams)),
    ).toEqual([
      { project: 'web', limit: '50' },
      { project: 'web', cursor: '7', limit: '50' },
    ]);
    expect(load.project).toBe('web');
    expect(load.projects).toEqual(['payments', 'web']);
    expect(load.releases).toMatchObject({
      state: 'loaded',
      result: {
        ok: true,
        value: { releases: [{ environment: 'production' }, { environment: 'production' }] },
      },
    });
  });

  test('with no project in the address, shows the first project the person sees', async () => {
    const { client, asked } = routedClient(answer);
    const load = await loadReleases(client, {}, now, 'UTC');
    expect(load.project).toBe('payments');
    expect(asked.some((path) => path.startsWith('/v1/releases?project=payments'))).toBe(true);
  });

  test('a project in the address the person cannot see is still offered', async () => {
    const { client } = routedClient(answer);
    expect((await loadReleases(client, { project: 'archive' }, now, 'UTC')).projects).toEqual([
      'archive',
      'payments',
      'web',
    ]);
  });

  test('with no project at all, asks for no releases', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/runs') ? accepted(runPage([])) : refused,
    );
    const load = await loadReleases(client, {}, now, 'UTC');
    expect(asked.filter((path) => path.startsWith('/v1/releases'))).toEqual([]);
    expect(load).toMatchObject({
      project: undefined,
      projects: [],
      releases: { state: 'loaded', result: { ok: true, value: { releases: [] } } },
    });
  });

  test('refused releases leave the screen unavailable', async () => {
    const { client } = routedClient((path) => (path.startsWith('/v1/runs') ? projects : refused));
    const load = await loadReleases(client, { project: 'web' }, now, 'UTC');
    expect(load.releases).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
  });
});
