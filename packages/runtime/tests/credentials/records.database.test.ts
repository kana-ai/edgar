import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, type MemberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { sealingKey } from '../../src/credentials/cipher';
import { parseLogin, type ChatgptLogin } from '../../src/credentials/login';
import {
  listCredentials,
  markCredential,
  ownCredential,
  renewStoredLogin,
  retireCredential,
  storeCredential,
  type MarkedCredential,
  type MarkTold,
  type NewCredential,
} from '../../src/credentials/records';
import { errors } from '../../src/error';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Reads a key that a test needs to be valid.
 * @param text The key text.
 * @returns The key.
 */
function keyOf(text: string) {
  const parsed = sealingKey(text);
  if (!parsed.ok) throw new Error('the test key does not parse');
  return parsed.value;
}

const key = keyOf(Buffer.alloc(32, 9).toString('base64'));

/**
 * Adds a member.
 * @param name The local part of the member's example.com address.
 * @returns The member's id.
 */
async function member(name: string): Promise<MemberId> {
  const row = await database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

const ada = await member('ada');
const grace = await member('grace');
const at = new Date('2026-11-28T10:00:00Z');
const adaKey = 'sentinel-ada-token-55e1';

/**
 * Builds a teller that keeps each mark it is told.
 * @param told Where the marks go.
 * @returns The teller.
 */
function tell(told: MarkedCredential[]): MarkTold {
  return async (_open, marked) => {
    told.push(marked);
  };
}

/**
 * Builds a credential to store.
 * @param owner Its owner.
 * @param value Its value.
 * @returns The credential.
 */
function credential(owner: MemberId, value: string): NewCredential {
  return {
    member: owner,
    provider: 'anthropic',
    kind: 'subscription',
    value,
    checked: { state: 'active' },
    at,
  };
}

/**
 * Stores a credential a test needs.
 * @param input The credential.
 * @returns Its id.
 */
async function stored(input: NewCredential): Promise<string> {
  const result = await storeCredential(database, key, input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

describe('stored credentials', () => {
  test('are sealed at rest and listed without their value', async () => {
    const id = await stored(credential(ada, adaKey));
    const row = await database
      .selectFrom('credentials')
      .select('sealed')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    const listed = await listCredentials(database, ada);
    expect(row.sealed.toString('utf8')).not.toContain(adaKey);
    expect(JSON.stringify(listed)).not.toContain(adaKey);
    expect(listed.ok ? listed.value.find((view) => view.id === id) : undefined).toMatchObject({
      owner: 'ada@example.com',
      provider: 'anthropic',
      kind: 'subscription',
      state: 'active',
    });
  });

  test("a member cannot remove, or read, someone else's credential", async () => {
    const id = await stored(credential(ada, adaKey));
    const removed = await retireCredential(database, grace, id);
    const read = await ownCredential(database, key, { member: grace, id });
    const still = await database
      .selectFrom('credentials')
      .select('state')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect([removed, read]).toMatchObject([
      { ok: false, error: { code: 'error_credential_not_found' } },
      { ok: false, error: { code: 'error_credential_not_found' } },
    ]);
    expect(still.state).toBe('active');
  });

  test('a member retires their own once; it leaves the list and a mark cannot revive it', async () => {
    const id = await stored(credential(grace, 'sentinel-grace-key-1'));
    const retired = await retireCredential(database, grace, id);
    const again = await retireCredential(database, grace, id);
    const told: MarkedCredential[] = [];
    await markCredential(database, id, { state: 'broken' }, { told: tell(told) });
    const listed = await listCredentials(database, grace);
    expect(told).toEqual([]);
    expect(retired).toMatchObject({ ok: true, value: { id, state: 'retired' } });
    expect(again).toMatchObject({ ok: false, error: { code: 'error_credential_not_found' } });
    expect(listed.ok && listed.value.some((view) => view.id === id)).toBe(false);
  });

  test('a mark tells whose credential it marked, in the transaction that wrote it', async () => {
    const id = await stored({ ...credential(ada, 'sentinel-ada-key-5'), kind: 'api_key' });
    const told: MarkedCredential[] = [];
    const seen: string[] = [];
    const marked = await markCredential(
      database,
      id,
      { state: 'broken' },
      {
        told: async (open, credential) => {
          told.push(credential);
          const row = await open
            .selectFrom('credentials')
            .select('state')
            .where('id', '=', id)
            .executeTakeFirstOrThrow();
          seen.push(row.state);
        },
      },
    );
    expect(marked).toEqual({ ok: true, value: undefined });
    expect(told).toEqual([
      { member: ada, provider: 'anthropic', kind: 'api_key', mark: { state: 'broken' } },
    ]);
    expect(seen).toEqual(['broken']);
  });

  test("a member lists only their own credentials, never another member's", async () => {
    await stored(credential(ada, 'sentinel-ada-key-3'));
    await stored(credential(grace, 'sentinel-grace-key-2'));
    const listed = await listCredentials(database, grace);
    const owners = listed.ok ? listed.value.map((view) => view.owner) : [];
    expect([...new Set(owners)]).toEqual(['grace@example.com']);
  });

  test('an API key keeps its last four characters as its hint, a subscription none, and the list reads it without the value', async () => {
    const apiKey = await stored({
      ...credential(ada, 'sentinel-ada-api-key-4F2a'),
      kind: 'api_key',
    });
    const subscription = await stored(credential(ada, 'sentinel-ada-token-9Zq1'));
    const listed = await listCredentials(database, ada);
    const hints = listed.ok
      ? listed.value
          .filter((view) => view.id === apiKey || view.id === subscription)
          .map((view) => [view.kind, view.hint])
      : [];
    expect(hints).toEqual([
      ['api_key', '4F2a'],
      ['subscription', null],
    ]);
    expect(JSON.stringify(listed)).not.toContain('sentinel-ada-api-key');
  });

  test('the owner reads the value back, and a wrong key cannot decrypt it', async () => {
    const id = await stored(credential(ada, adaKey));
    const right = await ownCredential(database, key, { member: ada, id });
    const wrong = await ownCredential(database, keyOf(Buffer.alloc(32, 1).toString('base64')), {
      member: ada,
      id,
    });
    expect(right).toMatchObject({ ok: true, value: { value: adaKey } });
    expect(wrong).toMatchObject({ ok: false, error: { code: 'error_credential_unreadable' } });
  });

  test('a credential limited by its check is stored limited, and a mark clears it', async () => {
    const until = new Date('2026-11-28T11:00:00Z');
    const id = await stored({
      ...credential(ada, 'sentinel-ada-key-2'),
      checked: { state: 'limited', until },
    });
    const limited = await database
      .selectFrom('credentials')
      .select(['state', 'limited_until'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await markCredential(database, id, { state: 'active' }, { checkedAt: at });
    const cleared = await database
      .selectFrom('credentials')
      .select(['state', 'limited_until', 'last_checked_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(limited).toEqual({ state: 'limited', limited_until: until });
    expect(cleared).toEqual({ state: 'active', limited_until: null, last_checked_at: at });
  });

  test('an OpenAI subscription is stored as its ChatGPT login without the API key of its file, and anything else is refused', async () => {
    const id = await stored({
      ...credential(ada, authFile('sentinel-refresh-1')),
      provider: 'openai',
    });
    const read = await ownCredential(database, key, { member: ada, id });
    const refused = await storeCredential(database, key, {
      ...credential(ada, 'sentinel-not-a-login'),
      provider: 'openai',
    });
    expect(read.ok && read.value.value.includes('sentinel-file-api-key')).toBe(false);
    expect(read.ok ? parseLogin(read.value.value) : read).toMatchObject({
      ok: true,
      value: { refreshToken: 'sentinel-refresh-1', accountId: 'account-1' },
    });
    expect(refused).toMatchObject({ ok: false, error: { code: 'error_credential_login_invalid' } });
  });
});

/**
 * Builds the content of a Codex auth.json.
 * @param refresh Its refresh token.
 * @returns The JSON text.
 */
function authFile(refresh: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: 'sentinel-file-api-key',
    tokens: {
      id_token: `${part({})}.${part({})}.sig`,
      access_token: `access-of-${refresh}`,
      refresh_token: refresh,
      account_id: 'account-1',
    },
  });
}

/**
 * Stores a ChatGPT login for ada and reads it back.
 * @param refresh Its refresh token.
 * @returns Its id and login.
 */
async function storedLogin(refresh: string) {
  const id = await stored({ ...credential(ada, authFile(refresh)), provider: 'openai' });
  const login = parseLogin(authFile(refresh));
  if (!login.ok) throw new Error(login.error.code);
  return { id, login: login.value };
}

/**
 * Reads the stored login of a credential.
 * @param id The credential.
 * @returns Its login and state.
 */
async function loginOf(id: string) {
  const read = await ownCredential(database, key, { member: ada, id });
  if (!read.ok) throw new Error(read.error.code);
  const login = parseLogin(read.value.value);
  if (!login.ok) throw new Error(login.error.code);
  return { login: login.value, state: read.value.view.state };
}

/**
 * Builds a renewal that answers with a rotated pair named after a label, and counts its calls.
 * @param label What the new tokens are named after.
 * @returns The renewal and its calls.
 */
function rotation(label: string) {
  const calls: string[] = [];
  return {
    calls,
    renew: (login: ChatgptLogin): Promise<Result<ChatgptLogin, Problem>> => {
      calls.push(login.refreshToken);
      return Promise.resolve(
        ok({ ...login, accessToken: `access-${label}`, refreshToken: `refresh-${label}` }),
      );
    },
  };
}

describe('renewStoredLogin', () => {
  test('saves the rotated pair and marks the login active in one write', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-a');
    await markCredential(database, id, { state: 'limited', until: new Date(Date.now() + 60_000) });
    const renewing = rotation('a2');
    const result = await renewStoredLogin(database, key, { id, login }, renewing.renew);
    expect(result).toMatchObject({ ok: true, value: { refreshToken: 'refresh-a2' } });
    expect(renewing.calls).toEqual(['sentinel-refresh-a']);
    expect(await loginOf(id)).toMatchObject({
      state: 'active',
      login: { accessToken: 'access-a2', refreshToken: 'refresh-a2', accountId: 'account-1' },
    });
  });

  test('a login another request already renewed is used as stored, with no new renewal', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-b');
    await renewStoredLogin(database, key, { id, login }, rotation('b2').renew);
    const late = rotation('b3');
    const result = await renewStoredLogin(database, key, { id, login }, late.renew);
    expect(result).toMatchObject({ ok: true, value: { refreshToken: 'refresh-b2' } });
    expect(late.calls).toEqual([]);
  });

  test('a refused renewal is returned and changes nothing', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-c');
    const refused = problem(errors, 'error_credential_refused', {
      provider: 'openai',
      status: 400,
    });
    const result = await renewStoredLogin(database, key, { id, login }, () =>
      Promise.resolve(err(refused)),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_credential_refused' } });
    expect((await loginOf(id)).login.refreshToken).toBe('sentinel-refresh-c');
  });

  test('a renewal refused because another worker renewed meanwhile gives that login', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-d');
    const refused = problem(errors, 'error_credential_refused', {
      provider: 'openai',
      status: 400,
    });
    const result = await renewStoredLogin(database, key, { id, login }, async (current) => {
      await renewStoredLogin(database, key, { id, login: current }, rotation('d2').renew);
      return err(refused);
    });
    expect(result).toMatchObject({ ok: true, value: { refreshToken: 'refresh-d2' } });
  });

  test('when two renew at once, the one saved first wins and the other uses it', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-e');
    const result = await renewStoredLogin(database, key, { id, login }, async (current) => {
      await renewStoredLogin(database, key, { id, login: current }, rotation('e2').renew);
      return rotation('e3').renew(current);
    });
    expect(result).toMatchObject({ ok: true, value: { refreshToken: 'refresh-e2' } });
    expect((await loginOf(id)).login.refreshToken).toBe('refresh-e2');
  });

  test('a retired login is not found', async () => {
    const { id, login } = await storedLogin('sentinel-refresh-f');
    await retireCredential(database, ada, id);
    const result = await renewStoredLogin(database, key, { id, login }, rotation('f2').renew);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_credential_not_found' } });
  });
});
