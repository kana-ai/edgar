import { holdsAnyRole, storedRoles } from '@edgar/access';
import type { AccessSection } from '@edgar/configuration';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { recordAudit } from '@edgar/engine';
import { read, transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { memberOf } from './access';
import { pageInMemory } from './cursor';

/** What invitations need: the database they live in, and `[access]`, which says how many days one waits and seeds the roles of members not stored yet. */
export interface InvitationDependencies {
  readonly database: Database;
  readonly access: AccessSection;
}

const dayMilliseconds = 86_400_000;

/**
 * Tells whether an email belongs to an active member who holds a role now.
 * @param open The open transaction.
 * @param access `[access]`, for a member whose roles are not stored yet.
 * @param email The email.
 * @returns True for a member with a role; false for nobody or a member taken out.
 */
async function holdsRole(
  open: DatabaseTransaction,
  access: AccessSection,
  email: string,
): Promise<boolean> {
  const member = await open
    .selectFrom('members')
    .select(['id', 'email', 'role'])
    .where('email', '=', email)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  return member !== undefined && holdsAnyRole(await storedRoles(open, member, access));
}

/**
 * Replaces the invitation waiting for an email with a new one, so sending again is a resend with a fresh expiry, and writes it to the audit log.
 * @param open The open transaction.
 * @param invitation The email, the role, who sends it and when it expires.
 * @param access `[access]`, for a member whose roles are not stored yet.
 * @returns When it was sent, `error_invitation_member`, or `error_invitation_changed` when another send won.
 */
async function replaceInvitation(
  open: DatabaseTransaction,
  invitation: {
    readonly email: string;
    readonly role: 'viewer' | 'operator' | 'admin';
    readonly invitedBy: MemberId | null;
    readonly expiresAt: Date;
  },
  access: AccessSection,
): Promise<Result<Date, Problem>> {
  const { email } = invitation;
  if (await holdsRole(open, access, email)) {
    return err(problem(errors, 'error_invitation_member', { email }));
  }
  await open
    .updateTable('invitations')
    .set({ status: 'revoked', answered_at: new Date() })
    .where('email', '=', email)
    .where('status', '=', 'pending')
    .execute();
  const row = await open
    .insertInto('invitations')
    .values({
      email,
      role: invitation.role,
      invited_by: invitation.invitedBy,
      expires_at: invitation.expiresAt,
    })
    .onConflict((conflict) => conflict.column('email').where('status', '=', 'pending').doNothing())
    .returning('created_at')
    .executeTakeFirst();
  if (row === undefined) return err(problem(errors, 'error_invitation_changed', { email }));
  await recordAudit(open, {
    actor: invitation.invitedBy,
    action: 'invitation.sent',
    target: email,
    detail: { role: invitation.role, expiresAt: invitation.expiresAt.toISOString() },
  });
  return ok(row.created_at);
}

/**
 * Builds the handler with which an Admin invites an email that is not a member, or a member taken out before, for `[access] invitation_days`; it replaces one already waiting.
 * @param dependencies The database and `[access]`.
 * @returns The handler.
 */
export function createInvitationCreate(
  dependencies: InvitationDependencies,
): Handler<'invitationCreate'> {
  const { database, access } = dependencies;
  return async (input, context) => {
    const invitedBy = memberOf(context.scope) ?? null;
    const expiresAt = new Date(Date.now() + access.invitation_days * dayMilliseconds);
    const sent = await transaction(database, (open) =>
      replaceInvitation(open, { ...input, invitedBy, expiresAt }, access),
    );
    if (!sent.ok) return sent;
    return ok({
      email: input.email,
      role: input.role,
      invitedBy: invitedBy === null ? null : context.scope.email,
      createdAt: sent.value.toISOString(),
      expiresAt: expiresAt.toISOString(),
      state: 'pending',
    });
  };
}

/**
 * Builds the handler with which an Admin revokes the invitation waiting for an email, and writes it to the audit log.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createInvitationRevoke(
  dependencies: Pick<InvitationDependencies, 'database'>,
): Handler<'invitationRevoke'> {
  const { database } = dependencies;
  return async (input, context) =>
    transaction(database, async (open) => {
      const { email } = input;
      const revoked = await open
        .updateTable('invitations')
        .set({ status: 'revoked', answered_at: new Date() })
        .where('email', '=', email)
        .where('status', '=', 'pending')
        .returning('role')
        .executeTakeFirst();
      if (revoked === undefined)
        return err(problem(errors, 'error_invitation_not_found', { email }));
      await recordAudit(open, {
        actor: memberOf(context.scope) ?? null,
        action: 'invitation.revoked',
        target: email,
        detail: { role: revoked.role },
      });
      return ok({ revoked: true });
    });
}

/**
 * Builds the handler that lists one page of the invitations still waiting, oldest first, each marked expired once its time passed.
 * shortcut: reads every waiting invitation before the page is cut; page in SQL if workspaces keep thousands waiting.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createInvitations(
  dependencies: Pick<InvitationDependencies, 'database'>,
): Handler<'invitations'> {
  const { database } = dependencies;
  return async (input) => {
    const rows = await read(database, (reader) =>
      reader
        .selectFrom('invitations')
        .leftJoin('members', 'members.id', 'invitations.invited_by')
        .select([
          'invitations.id',
          'invitations.email',
          'invitations.role',
          'invitations.created_at',
          'invitations.expires_at',
          'members.email as inviter',
        ])
        .where('invitations.status', '=', 'pending')
        .orderBy('invitations.id')
        .execute(),
    );
    if (!rows.ok) return rows;
    const now = Date.now();
    const page = pageInMemory(rows.value, (row) => row.id, input);
    return ok({
      invitations: page.rows.map((row) => ({
        email: row.email,
        role: row.role,
        invitedBy: row.inviter,
        createdAt: row.created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        state: row.expires_at.getTime() > now ? 'pending' : 'expired',
      })),
      count: page.count,
      nextCursor: page.nextCursor,
    });
  };
}
