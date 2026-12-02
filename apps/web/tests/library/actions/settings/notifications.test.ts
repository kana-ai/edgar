import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

const chatOnly = { chat: true, email: false };
const shown = {
  chat: { linked: true, handle: 'ada' },
  chatService: 'Slack',
  email: 'ada@example.com',
  when: {
    waiting: chatOnly,
    finished: chatOnly,
    failed: { chat: true, email: true },
    keyRefused: { chat: false, email: true },
    dailySummary: { chat: false, email: false },
  },
  reviewLevel: null,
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

const { linkChat, setNotify, setReviewLevel, testEmail, unlinkChat } =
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

describe('setReviewLevel', () => {
  test('sends the level and refreshes Settings', async () => {
    state.answer = accepted({ ...shown, reviewLevel: 'ask_blockers' });
    const outcome = await setReviewLevel({ level: 'ask_blockers' });
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/review'],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await setReviewLevel({ level: 'review_only' });
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('linkChat', () => {
  test('links chat and refreshes Settings', async () => {
    const outcome = await linkChat();
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/chat'],
      ['/settings'],
    ]);
  });

  test('returns the not found refusal, and refreshes nothing', async () => {
    state.answer = notFound;
    const outcome = await linkChat();
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_found', []]);
  });
});

describe('unlinkChat', () => {
  test('unlinks chat and refreshes Settings', async () => {
    state.answer = accepted({ ...shown, chat: { linked: false } });
    const outcome = await unlinkChat();
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/account/notifications/chat'],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await unlinkChat();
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
