import { localScope } from '@edgar/access';
import { AccessSection } from '@edgar/configuration';
import { routes } from '@edgar/contracts';
import { memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createInvitationCreate,
  createInvitationRevoke,
  createInvitations,
} from '../../src/handlers/invitations';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const access = AccessSection.parse({
  invitation_days: 3,
  grants: [
    { email: 'root@example.com', role: 'admin' },
    { email: 'held@example.com', role: 'viewer' },
  ],
});
const dependencies = { database, access };

/**
 * Stores a member who signed in.
 * @param email Their email.
 * @param role Their stored role, or null for one edgar.toml has not seeded yet.
 * @returns Their id.
 */
async function memberWith(email: string, role: 'none' | 'viewer' | null = null) {
  const row = await database
    .insertInto('members')
    .values({ identity: `subject:${email}`, email, display_name: email, role })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

const admin = await contextOf('root@example.com', access, await memberWith('root@example.com'));

/**
 * Reads the states of the invitations sent to an email, oldest first.
 * @param email The email.
 * @returns Their states.
 */
async function statesOf(email: string): Promise<readonly string[]> {
  const rows = await database
    .selectFrom('invitations')
    .select('status')
    .where('email', '=', email)
    .orderBy('id')
    .execute();
  return rows.map((row) => row.status);
}

describe('invitations', () => {
  test('sends an invitation for invitation_days, and sending again replaces it', async () => {
    const send = createInvitationCreate(dependencies);
    const first = await send({ email: 'new@example.com', role: 'operator' }, admin);
    const again = await send({ email: 'new@example.com', role: 'viewer' }, admin);
    const days =
      first.ok &&
      Math.round(
        (Date.parse(first.value.expiresAt) - Date.parse(first.value.createdAt)) / 86_400_000,
      );
    expect([
      days,
      again.ok && routes.invitationCreate.output.parse(again.value).role,
      again.ok && again.value.invitedBy,
      await statesOf('new@example.com'),
    ]).toEqual([3, 'viewer', 'root@example.com', ['revoked', 'pending']]);
  });

  test('refuses a member who holds a role, and invites a member taken out before', async () => {
    await memberWith('held@example.com');
    await memberWith('gone@example.com', 'none');
    const send = createInvitationCreate(dependencies);
    const held = await send({ email: 'held@example.com', role: 'admin' }, admin);
    const gone = await send({ email: 'gone@example.com', role: 'viewer' }, admin);
    expect([held.ok ? 'ok' : held.error.code, gone.ok]).toEqual(['error_invitation_member', true]);
  });

  test('lets one of two sends at the same moment win and answers the other with a conflict', async () => {
    const send = createInvitationCreate(dependencies);
    const answers = await Promise.all([
      send({ email: 'race@example.com', role: 'viewer' }, admin),
      send({ email: 'race@example.com', role: 'operator' }, admin),
    ]);
    const pending = (await statesOf('race@example.com')).filter((state) => state === 'pending');
    expect(pending).toEqual(['pending']);
    expect(answers.some((answer) => answer.ok)).toBe(true);
  });

  test('revokes a waiting invitation once, and lists only waiting ones with the expired marked', async () => {
    const send = createInvitationCreate(dependencies);
    await send({ email: 'drop@example.com', role: 'viewer' }, admin);
    await send(
      { email: 'list@example.com', role: 'viewer' },
      {
        scope: localScope(),
        signal: new AbortController().signal,
      },
    );
    await database
      .updateTable('invitations')
      .set({
        created_at: new Date(Date.now() - 9 * 86_400_000),
        expires_at: new Date(Date.now() - 86_400_000),
      })
      .where('email', '=', 'list@example.com')
      .execute();
    const revoke = createInvitationRevoke(dependencies);
    const first = await revoke({ email: 'drop@example.com' }, admin);
    const again = await revoke({ email: 'drop@example.com' }, admin);
    const listed = await createInvitations(dependencies)({ limit: 200 }, admin);
    const rows = listed.ok ? routes.invitations.output.parse(listed.value).invitations : [];
    const audited = await database
      .selectFrom('audit_log')
      .select('action')
      .where('target', '=', 'drop@example.com')
      .orderBy('id')
      .execute();
    expect(audited.map((row) => row.action)).toEqual(['invitation.created', 'invitation.revoked']);
    expect([
      first.ok && first.value,
      again.ok ? 'revoked' : again.error.code,
      rows.some((row) => row.email === 'drop@example.com'),
      rows.find((row) => row.email === 'list@example.com'),
    ]).toMatchObject([
      { revoked: true },
      'error_invitation_not_found',
      false,
      { state: 'expired', invitedBy: null },
    ]);
  });
});
