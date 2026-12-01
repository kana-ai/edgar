import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

const slackOnly = { slack: true, email: false };
const shown = {
  slack: { linked: true, handle: 'ada' },
  email: 'ada@example.com',
  when: {
    waiting: slackOnly,
    finished: slackOnly,
    failed: { slack: true, email: true },
    keyRefused: { slack: false, email: true },
    dailySummary: { slack: false, email: false },
  },
};

const notFound = {
  body: {
    ok: false,
    error: {
      code: 'not_found',
      message: 'No Slack account uses ada@example.com.',
      fix: 'Use ada@example.com as your address in Slack, or sign in to EDGAR with your Slack address, then link again.',
    },
  },
  status: 404,
};

const state: { answer: { body: unknown; status: number }; asked: string[] } = {
  answer: accepted(shown),
  asked: [],
};
const revalidated: string[] = [];

await mock.module('next/cache', () => ({
  revalidatePath: (path: string) => {
    revalidated.push(path);
  },
}));

await mock.module('#web/library/api/client', () => ({
  requestClient: async () => {
    const routed = routedClient(() => state.answer);
    state.asked = routed.asked;
    return routed.client;
  },
}));

const { linkSlack, setNotify, testEmail, unlinkSlack } =
  await import('#web/library/actions/settings/notifications');

beforeEach(() => {
  state.answer = accepted(shown);
  state.asked = [];
  revalidated.length = 0;
});

describe('setNotify', () => {
  test('sends the one choice and refreshes Settings', async () => {
    const outcome = await setNotify({ event: 'failed', channel: 'email', on: true });
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/when'],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await setNotify({ event: 'failed', channel: 'email', on: true });
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('linkSlack', () => {
  test('links Slack and refreshes Settings', async () => {
    const outcome = await linkSlack();
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/slack'],
      ['/settings'],
    ]);
  });

  test('returns the not found refusal, and refreshes nothing', async () => {
    state.answer = notFound;
    const outcome = await linkSlack();
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_found', []]);
  });
});

describe('unlinkSlack', () => {
  test('unlinks Slack and refreshes Settings', async () => {
    state.answer = accepted({ ...shown, slack: { linked: false } });
    const outcome = await unlinkSlack();
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/slack'],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await unlinkSlack();
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('testEmail', () => {
  test('answers where the test went, and refreshes nothing', async () => {
    state.answer = accepted({ sentTo: 'ada@example.com' });
    const outcome = await testEmail();
    expect([outcome, state.asked, revalidated]).toEqual([
      { ok: true, value: { sentTo: 'ada@example.com' } },
      ['/v1/account/notifications/test'],
      [],
    ]);
  });

  test('returns the refusal when no email can be sent', async () => {
    state.answer = {
      body: { ok: false, error: { code: 'unavailable', message: 'The test email was not sent.' } },
      status: 503,
    };
    const outcome = await testEmail();
    expect(outcome.ok ? 'ok' : outcome.error.code).toBe('unavailable');
  });
});
