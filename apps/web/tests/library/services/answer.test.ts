import { describe, expect, test } from 'bun:test';
import { loadAnswer } from '#web/library/services/answer';
import { refused, routedClient, runId } from '#tests/fixtures/runs';

const missing = {
  body: { ok: false, error: { code: 'not_found', message: 'No such run.' } },
  status: 404,
};

describe('loadAnswer', () => {
  test('hands back a refusal, so the page says it, instead of sending the person to the run', async () => {
    const { client } = routedClient(() => refused);
    const load = await loadAnswer(client, runId, new Date('2026-11-28T10:00:00Z'), 'UTC');
    expect(load).toMatchObject({ ok: false, error: { code: 'not_permitted' } });
  });

  test('finds no question on a run that does not exist, so the page opens the run', async () => {
    const { client } = routedClient(() => missing);
    const load = await loadAnswer(client, runId, new Date('2026-11-28T10:00:00Z'), 'UTC');
    expect(load).toEqual({ ok: true, value: undefined });
  });
});
