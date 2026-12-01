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

const { removeMember, revokeInvitation, sendInvitation, setMemberRole } =
  await import('#web/library/actions/settings/members');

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

describe('sendInvitation', () => {
  test('sends the invitation to the invitations route and refreshes Settings', async () => {
    state.answer = accepted({
      email: 'new@example.com',
      role: 'viewer',
      invitedBy: 'ada@example.com',
      createdAt: '2026-12-01T10:00:00.000Z',
      expiresAt: '2026-12-08T10:00:00.000Z',
      state: 'pending',
    });
    const outcome = await sendInvitation('new@example.com', 'viewer');
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/invitations'],
      ['/settings'],
    ]);
  });
});

describe('revokeInvitation', () => {
  test('revokes through the invitations route and refreshes Settings', async () => {
    state.answer = accepted({ revoked: true });
    const outcome = await revokeInvitation('new@example.com');
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/invitations'],
      ['/settings'],
    ]);
  });
});
