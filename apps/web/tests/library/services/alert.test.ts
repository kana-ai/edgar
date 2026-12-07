import { describe, expect, test } from 'bun:test';
import { alertPage } from '#web/library/services/alert';
import { accepted, listItem, refused, routedClient, runId, runPage } from '#tests/fixtures/runs';

const otherRun = '00000000-0000-4000-8000-000000000009';

describe('alertPage', () => {
  test('a known alert issue opens the newest run whose ticket ends in its id, not a run that only names it in its title', async () => {
    const { client, asked } = routedClient(() =>
      accepted(
        runPage([
          listItem({ runId: otherRun, ticket: 'OCT-40', title: 'Look into 3fa9c2d41b07' }),
          listItem({ ticket: 'prod:3fa9c2d41b07' }),
        ]),
      ),
    );
    expect(await alertPage(client, '3fa9c2d41b07')).toEqual({
      ok: true,
      value: `/runs/${runId}`,
    });
    const runs = asked.find((path) => path.startsWith('/v1/runs')) ?? '';
    expect(new URL(runs, 'http://edgard.test').searchParams.get('search')).toBe('3fa9c2d41b07');
  });

  test('an alert issue no run worked on finds no page', async () => {
    const { client } = routedClient(() =>
      accepted(runPage([listItem({ ticket: 'prod:3fa9c2d41b0799' })])),
    );
    expect(await alertPage(client, '3fa9c2d41b07')).toEqual({ ok: true, value: null });
  });

  test('an id no alert issue can have finds no page and asks edgard nothing', async () => {
    const { client, asked } = routedClient(() => accepted(runPage([])));
    expect(await alertPage(client, 'a b/c')).toEqual({ ok: true, value: null });
    expect(asked).toEqual([]);
  });

  test('a refused run list is passed on, never read as no run', async () => {
    const { client } = routedClient(() => refused);
    expect(await alertPage(client, '3fa9c2d41b07')).toMatchObject({
      ok: false,
      error: { code: 'not_permitted' },
    });
  });
});
