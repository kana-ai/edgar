import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { accepted, routedClient } from '#tests/fixtures/runs';

const state: { answer: { body: unknown; status: number }; asked: string[] } = {
  answer: accepted({}),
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

const { removeMember, setMemberRole } = await import('#web/library/actions/settings/members');

beforeEach(() => {
  revalidated.length = 0;
});

describe('setMemberRole', () => {
  test('sends the role to the members route and refreshes Settings', async () => {
    state.answer = accepted({ email: 'bo@example.com', role: 'operator', lastSeenAt: null });
    const outcome = await setMemberRole('bo@example.com', 'operator');
    expect([outcome.ok, state.asked, revalidated]).toEqual([true, ['/v1/members'], ['/settings']]);
  });

  test('passes not_found through for someone who never signed in, refreshing nothing', async () => {
    state.answer = {
      body: { ok: false, error: { code: 'not_found', message: 'No such member.' } },
      status: 404,
    };
    const outcome = await setMemberRole('new@example.com', 'viewer');
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_found', []]);
  });
});

describe('removeMember', () => {
  test('takes the member out through the members route and refreshes Settings', async () => {
    state.answer = accepted({ removed: true, keysRemoved: 2 });
    const outcome = await removeMember('bo@example.com');
    expect([outcome.ok && outcome.value, state.asked, revalidated]).toEqual([
      { removed: true, keysRemoved: 2 },
      ['/v1/members'],
      ['/settings'],
    ]);
  });
});
