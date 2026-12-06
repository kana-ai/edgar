import { describe, expect, test } from 'bun:test';
import { ok, Secret } from '@edgar/core';
import {
  accounts,
  chatAccountOf,
  lookup,
  mentions,
  type Accounts,
} from '../../src/notifier/people';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const ada = { name: 'Ada', email: 'ada@example.com' };

/**
 * Builds a lookup's access over a fake fetcher.
 * @param fetch The fake fetcher.
 * @returns The token and the fetcher.
 */
function accessOf(fetch: Parameters<typeof accounts>[0]['fetch']) {
  return { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') }, fetch };
}

describe('lookup', () => {
  test('finds a person by address, with the handle they show', async () => {
    const fake = replay([await fixture('lookup')]);
    const found = await lookup(accessOf(fake.fetch), ' Ada@Example.com ', signal);
    expect(found).toEqual(ok({ user: 'U0ADA00001', handle: 'ada' }));
    expect(fake.sent[0]?.url).toContain('email=ada%40example.com');
  });

  test('falls back on the real name, then the user name, when the person shows no display name', async () => {
    const named = { display_name: '', real_name: 'Ada Lovelace' };
    const users = [
      { id: 'U0ADA00001', name: 'ada.l', profile: named },
      { id: 'U0ADA00001', name: 'ada.l', profile: { display_name: '', real_name: '' } },
    ];
    const fake = replay(users.map((user) => answer(200, { ok: true, user })));
    const found = [
      await lookup(accessOf(fake.fetch), 'ada@example.com', signal),
      await lookup(accessOf(fake.fetch), 'ada@example.com', signal),
    ];
    expect(found).toEqual([
      ok({ user: 'U0ADA00001', handle: 'Ada Lovelace' }),
      ok({ user: 'U0ADA00001', handle: 'ada.l' }),
    ]);
  });

  test('finds nobody when Slack knows no such address', async () => {
    const fake = replay([await fixture('nobody')]);
    expect(await lookup(accessOf(fake.fetch), 'ada@example.com', signal)).toEqual(ok(undefined));
  });

  test("returns Slack's failure and a bad answer as failures", async () => {
    const fake = replay([await fixture('errors/ratelimited'), answer(200, { ok: true, user: {} })]);
    const failed = [
      await lookup(accessOf(fake.fetch), 'ada@example.com', signal),
      await lookup(accessOf(fake.fetch), 'ada@example.com', signal),
    ];
    expect(failed).toMatchObject([
      { ok: false, error: { code: 'error_slack_rate_limited' } },
      { ok: false, error: { code: 'error_slack_bad_answer' } },
    ]);
  });
});

describe('accounts.mention', () => {
  test('looks a person up once and keeps the answer for the mount', async () => {
    const fake = replay([await fixture('lookup')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention(' Ada@Example.com ', signal)).toEqual(ok('U0ADA00001'));
    expect(await people.mention('ada@example.com', signal)).toEqual(ok('U0ADA00001'));
    expect(fake.sent).toHaveLength(1);
  });

  test('keeps a miss, but returns a failure that may pass as temporary and asks again', async () => {
    const answers = [new TypeError('down'), await fixture('errors/ratelimited')];
    const fake = replay([...answers, await fixture('nobody'), await fixture('lookup')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention('ada@example.com', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_slack_unavailable', retry: 'temporary' },
    });
    expect(await people.mention('ada@example.com', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_slack_rate_limited', retry: 'temporary' },
    });
    expect(await people.mention('ada@example.com', signal)).toEqual(ok(undefined));
    expect(await people.mention('ada@example.com', signal)).toEqual(ok(undefined));
    expect(fake.sent).toHaveLength(3);
  });

  test('names nobody, without keeping the miss, when Slack refuses the lookup for good', async () => {
    const fake = replay([await fixture('errors/scope'), await fixture('lookup')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention('ada@example.com', signal)).toEqual(ok(undefined));
    expect(await people.mention('ada@example.com', signal)).toEqual(ok('U0ADA00001'));
  });

  test('asks nothing for no address', async () => {
    const fake = replay([]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention(undefined, signal)).toEqual(ok(undefined));
    expect(await people.mention('  ', signal)).toEqual(ok(undefined));
    expect(fake.sent).toHaveLength(0);
  });

  test('forgets the oldest answer past its bound', async () => {
    const answers = await Promise.all(Array.from({ length: 1002 }, () => fixture('nobody')));
    const fake = replay(answers);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    for (let index = 0; index < 1001; index += 1)
      await people.mention(`p${index}@example.com`, signal);
    await people.mention('p0@example.com', signal);
    await people.mention('p1000@example.com', signal);
    expect(fake.sent).toHaveLength(1002);
  });
});

/**
 * Builds accounts that count how many lookups run at once.
 * @param running The counts, written by each lookup.
 * @returns The accounts; each address is its own id.
 */
function counting(running: { now: number; most: number }): Accounts {
  return {
    mention: async (email) => {
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      await Bun.sleep(2);
      running.now -= 1;
      return ok(email);
    },
    own: () => Promise.resolve(ok({ userId: 'U0EDGAR001', botId: 'B0EDGAR001' })),
  };
}

describe('mentions', () => {
  test('looks up at most four people at once, in order', async () => {
    const running = { now: 0, most: 0 };
    const emails = Array.from({ length: 20 }, (_, index) => `p${index}@example.com`);
    const persons = emails.map((email) => ({ name: email, email }));
    expect(await mentions(counting(running), persons, signal)).toEqual(ok(emails));
    expect(running.most).toBe(4);
  });

  test('names nobody once the lookups are cancelled', async () => {
    const running = { now: 0, most: 0 };
    const cancelled = AbortSignal.abort();
    expect(await mentions(counting(running), [ada], cancelled)).toEqual(ok([]));
    expect(running.most).toBe(0);
  });

  test('returns the first failed lookup', async () => {
    const fake = replay([await fixture('errors/ratelimited')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await mentions(people, [ada], signal)).toMatchObject({
      ok: false,
      error: { code: 'error_slack_rate_limited', retry: 'temporary' },
    });
  });
});

/**
 * Builds accounts that know one address and record every address they were asked about.
 * @param known The address Slack knows, and its user id.
 * @param known.email The address.
 * @param known.user The user id.
 * @returns The accounts and the addresses asked.
 */
function knowing(known: { readonly email: string; readonly user: string }) {
  const asked: (string | undefined)[] = [];
  const people: Accounts = {
    mention: async (email) => {
      asked.push(email);
      return ok(email === known.email ? known.user : undefined);
    },
    own: () => Promise.resolve(ok({ userId: 'U0EDGAR001', botId: 'B0EDGAR001' })),
  };
  return { people, asked };
}

describe('chatAccountOf', () => {
  test('names the account a person linked without looking anybody up', async () => {
    const { people, asked } = knowing({ email: 'ada@example.com', user: 'U0ADA00001' });
    const linked = { ...ada, chatUser: 'U0ADA00009' };
    expect(await chatAccountOf(people, linked, signal)).toEqual(ok('U0ADA00009'));
    expect(asked).toEqual([]);
  });

  test('tries each address the person is known by, the sign-in address first, and names the first account found', async () => {
    const { people, asked } = knowing({ email: 'ada@acme-labs.example.com', user: 'U0ADA00002' });
    const person = { ...ada, emails: ['ada@example.com', 'ada@acme-labs.example.com'] };
    expect(await chatAccountOf(people, person, signal)).toEqual(ok('U0ADA00002'));
    expect(asked).toEqual(['ada@example.com', 'ada@acme-labs.example.com']);
  });

  test('names nobody once every address misses', async () => {
    const { people, asked } = knowing({ email: 'nobody@example.com', user: 'U0NOBODY01' });
    const person = { ...ada, emails: ['ada@acme-labs.example.com'] };
    expect(await chatAccountOf(people, person, signal)).toEqual(ok(undefined));
    expect(asked).toEqual(['ada@acme-labs.example.com', 'ada@example.com']);
  });
});
