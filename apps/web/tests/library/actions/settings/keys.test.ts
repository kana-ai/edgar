import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

const credentialId = '00000000-0000-4000-8000-0000000000c1';
const stored = {
  credentialId,
  owner: 'ada@example.com',
  provider: 'anthropic',
  kind: 'api_key',
  hint: '4F2a',
  state: 'active',
  limitedUntil: null,
  lastCheckedAt: '2026-11-28T09:02:00.000Z',
  createdAt: '2026-11-28T09:02:00.000Z',
};

const state: { answer: { body: unknown; status: number }; asked: string[] } = {
  answer: accepted(stored),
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

const { addKey, makeToken, removeKey, revokeToken, testKey, testWorkspaceKey } =
  await import('#web/library/actions/settings/keys');

const key = {
  provider: 'anthropic',
  kind: 'api_key',
  value: 'sk-test-12345678',
} as const;

beforeEach(() => {
  state.answer = accepted(stored);
  revalidated.length = 0;
});

describe('addKey', () => {
  test('sends the key in one call to an address without it, and refreshes Settings', async () => {
    const outcome = await addKey(key);
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/credentials'],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await addKey(key);
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('testKey', () => {
  test('checks the key at its own address and refreshes Settings', async () => {
    const outcome = await testKey(credentialId);
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      [`/v1/credentials/${credentialId}/checks`],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await testKey(credentialId);
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('removeKey', () => {
  test('retires the key at its own address and refreshes Settings', async () => {
    state.answer = accepted({ ...stored, state: 'retired' });
    const outcome = await removeKey(credentialId);
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      [`/v1/credentials/${credentialId}/retirements`],
      ['/settings'],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await removeKey(credentialId);
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('testWorkspaceKey', () => {
  const workspaceKey = {
    variable: 'OPENAI_API_KEY',
    label: 'OpenAI API key',
    provider: 'openai',
    kind: 'api_key',
    set: true,
    check: { state: 'active', limitedUntil: null, checkedAt: '2026-11-28T09:02:00.000Z' },
  };

  test('checks the key at its own address and refreshes Settings', async () => {
    state.answer = accepted(workspaceKey);
    const outcome = await testWorkspaceKey('OPENAI_API_KEY');
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      true,
      ['/v1/workspace/keys/OPENAI_API_KEY/checks'],
      ['/settings'],
    ]);
  });

  test('refuses a name that is no environment variable without asking the server', async () => {
    state.asked = [];
    const outcome = await testWorkspaceKey('github token');
    expect([outcome.ok ? 'ok' : outcome.error.code, state.asked, revalidated]).toEqual([
      'invalid_input',
      [],
      [],
    ]);
  });

  test('returns the refusal and refreshes nothing', async () => {
    state.answer = refused;
    const outcome = await testWorkspaceKey('OPENAI_API_KEY');
    expect([outcome.ok ? 'ok' : outcome.error.code, revalidated]).toEqual(['not_permitted', []]);
  });
});

describe('access tokens', () => {
  const tokenId = '00000000-0000-4000-8000-0000000000d1';
  const shown = {
    tokenId,
    name: 'laptop',
    access: 'read',
    createdAt: '2026-11-28T09:02:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
  };

  test('makes a token in one call, answers its text and refreshes Settings', async () => {
    state.answer = accepted({ ...shown, token: `edgar_pat_${'A'.repeat(43)}` });
    const outcome = await makeToken({ name: 'laptop', access: 'read' });
    expect([outcome.ok && outcome.value.token, state.asked, revalidated]).toEqual([
      `edgar_pat_${'A'.repeat(43)}`,
      ['/v1/tokens'],
      ['/settings'],
    ]);
  });

  test('revokes a token by its id and refreshes nothing when the server refuses', async () => {
    state.answer = refused;
    const outcome = await revokeToken(tokenId);
    expect([outcome.ok, state.asked, revalidated]).toEqual([
      false,
      [`/v1/tokens/${tokenId}/revocations`],
      [],
    ]);
  });
});
