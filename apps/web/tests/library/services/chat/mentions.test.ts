import { describe, expect, test } from 'bun:test';
import { runId, other, third } from '#tests/fixtures/chat';
import { aboutOf, mentionsOf } from '#web/library/services/chat/mentions';

describe('mentionsOf and aboutOf', () => {
  test("names a run by its card's short key, not the tracker's internal id", () => {
    const keyed = mentionsOf([
      {
        runId,
        ticket: '00000000-0000-4000-8000-000000000412',
        ticketKey: 'ENG-412',
        title: 'Export',
        state: 'running',
        project: 'web',
      },
    ]);
    expect(keyed.items[0]?.id).toBe('ENG-412');
  });

  const runs = [
    { runId, ticket: 'WEB-7', title: 'Fix the login page', state: 'running', project: 'web' },
    { runId: other, ticket: '', title: 'Nightly window', state: 'failed', project: 'api' },
    {
      runId: third,
      ticket: 'acme/payments-api#7',
      title: 'Retry refunds',
      state: 'waiting',
      project: 'payments',
    },
  ] as const;
  const mentions = mentionsOf(runs);

  test('offers each recent run under the # menu, by its ticket without the owner, or the start of its id', () => {
    expect(mentions).toEqual({
      items: [
        { group: 'Runs', id: 'WEB-7', state: 'running', title: 'Fix the login page', meta: 'web' },
        { group: 'Runs', id: '0195f0a0', state: 'failed', title: 'Nightly window', meta: 'api' },
        {
          group: 'Runs',
          id: 'payments-api#7',
          state: 'waiting',
          title: 'Retry refunds',
          meta: 'payments',
        },
      ],
      runIds: { 'WEB-7': runId, '0195f0a0': other, 'payments-api#7': third },
    });
  });

  test.each([
    ['@edgar why did #WEB-7 stop?', runId],
    ['what about #0195f0a0', other],
    ['why is #payments-api#7 waiting?', third],
    ['#WEB-7 or #0195f0a0', undefined],
    ['no mention', undefined],
  ])('reads the one run a message mentions: %s', (text, expected) => {
    expect(aboutOf(text, mentions.runIds)).toBe(expected);
  });
});
