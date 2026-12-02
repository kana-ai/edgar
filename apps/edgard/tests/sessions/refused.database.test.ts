import { memberId, ok, type MemberId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import type { MarkedCredential } from '@edgar/runtime';
import { afterAll, describe, expect, test } from 'bun:test';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import { credentialName, tellRefused } from '../../src/sessions/refused';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const now = new Date('2026-12-01T10:30:00Z');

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

/**
 * Tells one mark in its own transaction.
 * @param marked The marked credential.
 * @param at The time of the mark.
 * @returns Once told.
 */
async function told(marked: MarkedCredential, at: Date = now): Promise<void> {
  const done = await transaction(database, async (open) =>
    ok(await tellRefused(open, marked, [anthropic, openai], at)),
  );
  if (!done.ok) throw new Error(`the mark was not told: ${done.error.code}`);
}

/**
 * Reads the notices queued for a person.
 * @param person The person.
 * @returns Each row's subscriber, dedupe key and notice.
 */
function queuedFor(person: MemberId) {
  return database
    .selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'payload'])
    .where('subscriber', 'like', `person:${person}:%`)
    .orderBy('dedupe_key')
    .orderBy('subscriber')
    .execute();
}

describe('tellRefused', () => {
  test('queues one notice per provider, state and UTC day on the channels the person chose, never with the key', async () => {
    const ada = await member('ada');
    const broken = {
      member: ada,
      provider: 'anthropic',
      kind: 'api_key',
      mark: { state: 'broken' },
    } as const satisfies MarkedCredential;
    await told(broken);
    await told(broken, new Date('2026-12-01T23:59:00Z'));
    await told({ ...broken, kind: 'subscription' });
    await told(broken, new Date('2026-12-02T00:01:00Z'));
    const payload = {
      kind: 'health',
      state: 'key',
      summary:
        'Your Anthropic API key was refused, so EDGAR stopped using it for your runs. Replace it, or test it again, in Settings › Model keys.',
    };
    expect(await queuedFor(ada)).toEqual(
      ['2026-12-01', '2026-12-02'].map((day) => ({
        subscriber: `person:${ada}:email`,
        dedupe_key: `key:${ada}:anthropic:broken:${day}`,
        payload,
      })),
    );
  });

  test('says until when a limited key rests, by chat too when the person chose it', async () => {
    const grace = await member('grace');
    await database
      .insertInto('member_notifications')
      .values({ member_id: grace, event: 'keyRefused', channel: 'chat', enabled: true })
      .execute();
    await told({
      member: grace,
      provider: 'openai',
      kind: 'subscription',
      mark: { state: 'limited', until: new Date('2026-12-01T14:05:00Z') },
    });
    const summary =
      'Your ChatGPT login reached its limit, so EDGAR rests it until 2026-12-01 14:05 UTC and then uses it again for your runs. Settings › Model keys shows its state.';
    expect(await queuedFor(grace)).toEqual(
      ['chat', 'email'].map((channel) => ({
        subscriber: `person:${grace}:${channel}`,
        dedupe_key: `key:${grace}:openai:limited:2026-12-01`,
        payload: { kind: 'health', state: 'key', summary },
      })),
    );
  });

  test('queues nothing for a key that works again, or for a person who turned the notice off', async () => {
    const [linus, alan] = await Promise.all([member('linus'), member('alan')]);
    await database
      .insertInto('member_notifications')
      .values({ member_id: alan, event: 'keyRefused', channel: 'email', enabled: false })
      .execute();
    await told({ member: linus, provider: 'openai', kind: 'api_key', mark: { state: 'active' } });
    await told({ member: alan, provider: 'openai', kind: 'api_key', mark: { state: 'broken' } });
    expect([await queuedFor(linus), await queuedFor(alan)]).toEqual([[], []]);
  });
});

describe('credentialName', () => {
  test("names a credential as its provider labels it, and by the provider's id when no mounted runtime uses it", () => {
    const names = [
      credentialName([anthropic, openai], { provider: 'openai', kind: 'subscription' }),
      credentialName([anthropic], { provider: 'openai', kind: 'api_key' }),
    ];
    expect(names).toEqual(['ChatGPT login', 'openai API key']);
  });
});
