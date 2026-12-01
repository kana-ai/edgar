import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

const state: { answer: { body: unknown; status: number }; asked: string[] } = {
  answer: accepted({ entries: [], count: 0, nextCursor: null }),
  asked: [],
};

await mock.module('#web/library/api/client', () => ({
  requestClient: async () => {
    const routed = routedClient(() => state.answer);
    state.asked = routed.asked;
    return routed.client;
  },
}));

const { readAudit } = await import('#web/library/actions/settings/audit');

beforeEach(() => {
  state.answer = accepted({ entries: [], count: 0, nextCursor: null });
  state.asked = [];
});

describe('readAudit', () => {
  test('asks for the page with its filters', async () => {
    const outcome = await readAudit({ limit: 10, offset: 10, kind: 'setting' });
    expect([outcome.ok, state.asked]).toEqual([
      true,
      ['/v1/audit?limit=10&kind=setting&offset=10'],
    ]);
  });

  test('refuses a query the route does not take, and sends nothing', async () => {
    const outcome = await readAudit({ limit: 10, person: 'not an email' });
    expect([outcome.ok ? 'ok' : outcome.error.code, state.asked]).toEqual(['invalid_input', []]);
  });

  test('returns the refusal', async () => {
    state.answer = refused;
    const outcome = await readAudit({ limit: 10 });
    expect(outcome.ok ? 'ok' : outcome.error.code).toBe('not_permitted');
  });
});
