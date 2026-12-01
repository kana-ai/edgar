import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { errorsOf, loadErrors, seenOf } from '#web/library/services/errors';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

type Kind = OutputOf<'errors'>['errors'][number];

const now = new Date('2026-12-01T15:00:00.000Z');

const kind = (overrides: Partial<Kind>): Kind => ({
  id: '0193a4f2-0000-7000-8000-000000000001',
  source: 'google-cloud-logging',
  project: 'acme',
  title: 'Cloud Logging · api: TypeError',
  body: 'Log incident from Cloud Logging.',
  seen: 1204,
  incidents: 3,
  firstSeenAt: '2026-11-28T08:02:00.000Z',
  lastSeenAt: '2026-12-01T10:21:00.000Z',
  state: 'open',
  run: null,
  ...overrides,
});

const found = (errors: readonly Kind[]): OutputOf<'errors'> => ({
  errors: [...errors],
  count: 25,
  sources: ['docker', 'google-cloud-logging'],
  projects: ['acme', 'billing'],
});

describe('seenOf', () => {
  test('says once, how many times, and in how many incidents when more than one', () => {
    expect([
      seenOf({ seen: 1, incidents: 1 }),
      seenOf({ seen: 48, incidents: 1 }),
      seenOf({ seen: 1204, incidents: 3 }),
    ]).toEqual(['Once', '48 times', '1,204 times in 3 incidents']);
  });
});

describe('errorsOf', () => {
  test('draws each kind with when it was seen and what EDGAR did, and its panel with its run', () => {
    const runId = '0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50';
    const page = errorsOf(
      found([kind({ run: { runId, state: 'waiting', outcome: 'review' } })]),
      { page: 3, size: 10, project: 'acme' },
      now,
      'UTC',
    );
    expect(page.rows).toEqual([
      {
        id: '0193a4f2-0000-7000-8000-000000000001',
        title: 'Cloud Logging · api: TypeError',
        sub: 'acme · google-cloud-logging',
        seen: 1204,
        firstSeen: 'Sat',
        lastSeen: '10:21',
        triage: { kind: 'asked', label: 'Pull request to review' },
      },
    ]);
    expect(page.details['0193a4f2-0000-7000-8000-000000000001']).toEqual({
      sub: 'acme · google-cloud-logging · last seen 10:21',
      properties: [
        { label: 'Seen', value: '1,204 times in 3 incidents' },
        { label: 'First seen', value: 'Sat, 08:02' },
        { label: 'Last seen', value: '10:21' },
        { label: 'Run', value: '0193a4f2 · Pull request to review' },
      ],
      text: 'Log incident from Cloud Logging.',
      time: '10:21',
      runId,
    });
    expect([page.page, page.filters, page.sources]).toEqual([
      { index: 3, size: 10, total: 25 },
      { project: 'acme' },
      ['docker', 'google-cloud-logging'],
    ]);
  });

  test('says an incident with no run is closed upstream, and a sighting with no times is not known', () => {
    const page = errorsOf(
      found([kind({ state: 'closed', seen: 1, incidents: 1, firstSeenAt: null })]),
      { page: 1, size: 10 },
      now,
      'UTC',
    );
    expect(page.rows[0]?.firstSeen).toBe('Not known');
    expect(page.details['0193a4f2-0000-7000-8000-000000000001']?.properties).toEqual([
      { label: 'Seen', value: 'Once' },
      { label: 'First seen', value: 'Not known' },
      { label: 'Last seen', value: '10:21' },
      { label: 'Upstream', value: 'Closed' },
    ]);
  });
});

describe('loadErrors', () => {
  const address = { page: 3, size: 20, source: 'docker' } as const;
  const unavailable = {
    body: { ok: false, error: { code: 'unavailable', message: 'Try again.' } },
    status: 503,
  };

  test('reads the page asked for by its offset, kept to the filters set', async () => {
    const { client, asked } = routedClient(() => accepted(found([])));
    const load = await loadErrors(client, address, now, 'UTC');
    expect(asked.at(-1)).toBe('/v1/errors?source=docker&limit=20&offset=40');
    expect(load.kind === 'loaded' && load.errors.state === 'loaded' && load.errors.result.ok).toBe(
      true,
    );
  });

  test('offers Retry when the server did not answer, and refuses a person it denies', async () => {
    const down = await loadErrors(routedClient(() => unavailable).client, address, now, 'UTC');
    const denied = await loadErrors(routedClient(() => refused).client, address, now, 'UTC');
    expect(down).toEqual({
      kind: 'loaded',
      errors: { state: 'loaded', result: { ok: false, error: 'unavailable' } },
    });
    expect(denied.kind === 'refused' ? denied.refusal.code : undefined).toBe('not_permitted');
  });
});
