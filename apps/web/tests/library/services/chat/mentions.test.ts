import { describe, expect, test } from 'bun:test';
import { runId, other, third } from '#tests/fixtures/chat';
import { aboutOf, mentionsOf, namesOf } from '#web/library/services/chat/mentions';

describe('mentionsOf and aboutOf', () => {
  test("names a run by its card's short key, not the tracker's internal id", () => {
    const keyed = mentionsOf([
      {
        runId,
        ticket: '00000000-0000-4000-8000-000000000412',
        ticketKey: 'ENG-412',
        source: 'linear',
        title: 'Export',
        state: 'running',
        project: 'web',
      },
    ]);
    expect(keyed.items[0]?.id).toBe('ENG-412');
  });

  const runs = [
    {
      runId,
      ticket: 'WEB-7',
      ticketKey: 'WEB-7',
      source: 'linear',
      title: 'Fix the login page',
      state: 'running',
      project: 'web',
    },
    {
      runId: other,
      ticket: '',
      source: 'google-cloud-logging',
      sourceName: 'Cloud Logging',
      title: 'Nightly window',
      state: 'failed',
      project: 'api',
    },
    {
      runId: third,
      ticket: 'acme/payments-api#7',
      source: 'github',
      title: 'Retry refunds',
      state: 'waiting',
      project: 'payments',
    },
  ] as const;
  const mentions = mentionsOf(runs);

  test('offers each recent run under the # menu, by its ticket without the owner, or by what started it', () => {
    expect(mentions).toEqual({
      items: [
        { group: 'Runs', id: 'WEB-7', state: 'running', title: 'Fix the login page', meta: 'web' },
        {
          group: 'Runs',
          id: 'Cloud-Logging-run',
          state: 'failed',
          title: 'Nightly window',
          meta: 'api',
        },
        {
          group: 'Runs',
          id: 'payments-api#7',
          state: 'waiting',
          title: 'Retry refunds',
          meta: 'payments',
        },
      ],
      runIds: { 'WEB-7': runId, 'Cloud-Logging-run': other, 'payments-api#7': third },
    });
  });

  test.each([
    ['@edgar why did #WEB-7 stop?', runId],
    ['what about #Cloud-Logging-run', other],
    ['why is #payments-api#7 waiting?', third],
    ['#WEB-7 or #Cloud-Logging-run', undefined],
    ['no mention', undefined],
  ])('reads the one run a message mentions: %s', (text, expected) => {
    expect(aboutOf(text, mentions.runIds)).toBe(expected);
  });
});

describe('namesOf', () => {
  test('tells runs of one name apart by revision, then by a count, never by a piece of their id', () => {
    const names = namesOf([
      { runId, ticket: 'acme/web#13', source: 'github', revision: 1 },
      { runId: other, ticket: 'acme/web#13', source: 'revise', revision: 2 },
      { runId: third, ticket: '' },
      { runId: '0195f0a0-0000-7000-8000-0000000000a4', ticket: '' },
      { runId: '0195f0a0-0000-7000-8000-0000000000a5', ticket: '' },
    ]);
    expect([...names.values()]).toEqual(['web#13', 'web-revision-2#13', 'Run', 'Run-2', 'Run-3']);
  });
});
