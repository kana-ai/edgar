import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { accounts } from '../../src/notifier/people';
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
