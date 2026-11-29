import { describe, expect, test } from 'bun:test';
import { ok, Secret } from '@edgar/core';
import { accounts, mentions, type Accounts } from '../../src/notifier/people';
import { fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

describe('accounts.mention', () => {
  test('looks a person up once and keeps the answer for the mount', async () => {
    const fake = replay([await fixture('lookup')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention(' Ada@Example.com ', signal)).toBe('U0ADA00001');
    expect(await people.mention('ada@example.com', signal)).toBe('U0ADA00001');
    expect(fake.sent).toHaveLength(1);
  });

  test('keeps a miss, but asks again after a failure', async () => {
    const fake = replay([new TypeError('down'), await fixture('nobody'), await fixture('lookup')]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention('ada@example.com', signal)).toBeUndefined();
    expect(await people.mention('ada@example.com', signal)).toBeUndefined();
    expect(await people.mention('ada@example.com', signal)).toBeUndefined();
    expect(fake.sent).toHaveLength(2);
  });

  test('asks nothing for no address', async () => {
    const fake = replay([]);
    const people = accounts({
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
    });
    expect(await people.mention(undefined, signal)).toBeUndefined();
    expect(await people.mention('  ', signal)).toBeUndefined();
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
      return email;
    },
    own: () => Promise.resolve(ok({ userId: 'U0EDGAR001', botId: 'B0EDGAR001' })),
  };
}

describe('mentions', () => {
  test('looks up at most four people at once, in order', async () => {
    const running = { now: 0, most: 0 };
    const emails = Array.from({ length: 20 }, (_, index) => `p${index}@example.com`);
    expect(await mentions(counting(running), emails, signal)).toEqual(emails);
    expect(running.most).toBe(4);
  });

  test('names nobody once the lookups are cancelled', async () => {
    const running = { now: 0, most: 0 };
    const cancelled = AbortSignal.abort();
    expect(await mentions(counting(running), ['ada@example.com'], cancelled)).toEqual([]);
    expect(running.most).toBe(0);
  });
});
