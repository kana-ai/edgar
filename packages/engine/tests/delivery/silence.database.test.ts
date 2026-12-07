import { afterAll, describe, expect, test } from 'bun:test';
import { asOwner, freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import type { JsonValue } from '@edgar/database';
import type { OutboxMessage } from '../../src/delivery/outbox';
import { keepDecision, silenceSubscriber } from '../../src/delivery/silence';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const owed = {
  mount: 'github-alerts',
  upstreamId: 'acme/api/dependabot/7',
  note: 'We accept this: the tool only runs in tests.',
  reason: 'accepted',
  decidedAt: '2026-11-20T10:00:00.000Z',
};

/**
 * Builds a delivered outbox message for the silence subscriber.
 * @param payload The payload.
 * @returns The message.
 */
function messageOf(payload: JsonValue): OutboxMessage {
  return {
    id: 'row-1',
    subscriber: silenceSubscriber,
    runId: null,
    dedupeKey: 'silence:c-1',
    payload,
    attempts: 1,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('hash') },
  };
}

/**
 * Reads the decisions kept on a mount.
 * @param mount The mount.
 * @returns Each finding with its words, reason and time.
 */
async function decisionsOn(mount: string) {
  const rows = await fresh.database
    .selectFrom('decisions')
    .select(['finding', 'note', 'reason', 'decided_at'])
    .where('extension', '=', mount)
    .orderBy('finding')
    .execute();
  return rows.map((row) => ({ ...row, decided_at: row.decided_at.toISOString() }));
}

describe('keepDecision', () => {
  test('keeps the decision of each finding a delivered close holds, and only a newer decision replaces it', async () => {
    const first = 'acme/api|GHSA-aaaa-bbbb-cccc|package.json';
    const second = 'acme/api|GHSA-dddd-eeee-ffff|package.json';
    const findings = [first, second];
    const newer = {
      ...owed,
      note: 'Not used any more.',
      reason: 'unused',
      decidedAt: '2026-11-21T10:00:00.000Z',
    };
    const older = { ...owed, note: 'An older answer.', decidedAt: '2026-11-19T10:00:00.000Z' };
    expect(await keepDecision(fresh.database, messageOf({ ...owed, findings }))).toEqual({
      ok: true,
      value: undefined,
    });
    await keepDecision(fresh.database, messageOf({ ...newer, findings: [first] }));
    await keepDecision(fresh.database, messageOf({ ...older, findings }));
    expect(await decisionsOn('github-alerts')).toEqual([
      { finding: first, note: newer.note, reason: 'unused', decided_at: newer.decidedAt },
      { finding: second, note: owed.note, reason: 'accepted', decided_at: owed.decidedAt },
    ]);
  });

  test('asks the outbox to try again when the decision cannot be kept', async () => {
    await asOwner(fresh.database, (open) =>
      sql`ALTER TABLE decisions ADD CONSTRAINT decisions_refused_check CHECK (finding <> 'refused')`.execute(
        open,
      ),
    );
    const kept = await keepDecision(fresh.database, messageOf({ ...owed, findings: ['refused'] }));
    expect(kept).toMatchObject({
      ok: false,
      error: { code: 'error_silence_unrecorded', retry: 'temporary' },
    });
  });

  test('keeps nothing for a close that holds no finding key', async () => {
    const mount = 'aikido';
    expect(await keepDecision(fresh.database, messageOf({ ...owed, mount }))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await decisionsOn(mount)).toEqual([]);
  });
});
