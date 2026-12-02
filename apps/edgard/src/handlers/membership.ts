import { rolesOf, seedRoles, storedRoles, type Standing, type StoredMember } from '@edgar/access';
import type { AccessSection } from '@edgar/configuration';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import {
  memberRow,
  parseRow,
  transaction,
  type Database,
  type DatabaseTransaction,
} from '@edgar/database';
import { recordAudit } from '@edgar/engine';
import { listCredentials, retireCredential } from '@edgar/runtime';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { memberOf } from './access';

/** What changing who is in the workspace needs: the database the members, their roles and their keys live in, and `[access]`, the seed of roles the database does not hold yet. */
export interface MembershipDependencies {
  readonly database: Database;
  readonly access: AccessSection;
}

/**
 * Locks every active member row, in id order so two changes never wait on each other, and counts the admins among them other than one member.
 * @param open The open transaction.
 * @param access `[access]`, for members whose roles are not stored yet.
 * @param member The member left out.
 * @returns How many other admins the workspace has.
 */
async function adminsBesides(
  open: DatabaseTransaction,
  access: AccessSection,
  member: string,
): Promise<number> {
  const rows = await open
    .selectFrom('members')
    .select(['id', 'email', 'role'])
    .where('archived_at', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute();
  return rows.filter(
    (row) => row.id !== member && (row.role ?? rolesOf(access, row.email).workspace) === 'admin',
  ).length;
}

/**
 * Finds the active member an email names.
 * @param open The open transaction.
 * @param email The email, lower-cased.
 * @returns The member, also one whose role is none, `error_member_not_found`, or a corrupt row.
 */
async function memberByEmail(
  open: DatabaseTransaction,
  email: string,
): Promise<
  Result<StoredMember & { readonly id: MemberId; readonly last_seen_at: Date | null }, Problem>
> {
  const row = await open
    .selectFrom('members')
    .selectAll()
    .where('email', '=', email)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return err(problem(errors, 'error_member_not_found', { email }));
  return parseRow(memberRow, 'members', email, row);
}

/**
 * Sets a member's workspace role in the database, after storing what edgar.toml gave them, and writes it to the audit log; none also takes every project grant away. The last admin keeps their role.
 * @param open The open transaction.
 * @param access `[access]`, the seed.
 * @param member The member.
 * @param change The new workspace role, or none to take them out, and who changes it, null for the server's command line.
 * @returns Nothing, or `error_last_admin`.
 */
async function setRole(
  open: DatabaseTransaction,
  access: AccessSection,
  member: StoredMember,
  change: { readonly role: Standing; readonly actor: MemberId | null },
): Promise<Result<undefined, Problem>> {
  const { role, actor } = change;
  const others = await adminsBesides(open, access, member.id);
  const current = await storedRoles(open, member, access);
  if (current.workspace === 'admin' && role !== 'admin' && others === 0) {
    return err(problem(errors, 'error_last_admin', { email: member.email }));
  }
  await seedRoles(open, member, access);
  await open.updateTable('members').set({ role }).where('id', '=', member.id).execute();
  if (role === 'none') {
    await open.deleteFrom('member_grants').where('member_id', '=', member.id).execute();
  }
  await recordAudit(
    open,
    role === 'none'
      ? {
          actor,
          action: 'member.removed',
          target: member.email,
          detail: { role: current.workspace },
        }
      : {
          actor,
          action: 'member.role_changed',
          target: member.email,
          detail: { before: current.workspace, after: role },
        },
  );
  return ok(undefined);
}

/**
 * Retires every model key a member stored, one by one as removing a key does; a key retired meanwhile is not counted.
 * @param database The database.
 * @param member The member.
 * @returns How many keys this call retired, or the failure that stopped it.
 */
async function retireKeys(database: Database, member: MemberId): Promise<Result<number, Problem>> {
  const listed = await listCredentials(database, member);
  if (!listed.ok) return listed;
  let removed = 0;
  for (const key of listed.value) {
    const retired = await retireCredential(database, member, key.id);
    if (retired.ok) removed += 1;
    else if (retired.error.code !== 'error_credential_not_found') return retired;
  }
  return ok(removed);
}

/**
 * Takes a member out of the workspace: their roles become none and their access tokens are revoked in the same transaction, then their stored model keys are retired. Runs they started keep going and stay in history; a run that paid with their key finds no key at its next model call.
 * @param dependencies The database and `[access]`.
 * @param email The member's email.
 * @param actor Who takes them out, null for the server's command line.
 * @returns How many keys were retired, `error_member_not_found`, `error_last_admin`, or the database failure.
 */
async function removeMember(
  dependencies: MembershipDependencies,
  email: string,
  actor: MemberId | null,
): Promise<Result<number, Problem>> {
  const { database, access } = dependencies;
  const removed = await transaction(database, async (open) => {
    const member = await memberByEmail(open, email);
    if (!member.ok) return member;
    if (member.value.role === 'none') {
      return err(problem(errors, 'error_member_not_found', { email }));
    }
    const set = await setRole(open, access, member.value, { role: 'none', actor });
    if (!set.ok) return set;
    await open
      .updateTable('access_tokens')
      .set({ revoked_at: sql<Date>`coalesce(revoked_at, now())` })
      .where('member_id', '=', member.value.id)
      .execute();
    return ok(member.value.id);
  });
  return removed.ok ? retireKeys(database, removed.value) : removed;
}

/**
 * Builds the handler that takes the caller out of the workspace, as an Admin removing them would; it applies at their next request.
 * @param dependencies The database and `[access]`.
 * @returns The handler.
 */
export function createAccountLeave(dependencies: MembershipDependencies): Handler<'accountLeave'> {
  return async (_input, context) => {
    if (memberOf(context.scope) === undefined)
      return err(problem(errors, 'error_account_member_only'));
    const removed = await removeMember(
      dependencies,
      context.scope.email,
      memberOf(context.scope) ?? null,
    );
    return removed.ok ? ok({ left: true, keysRemoved: removed.value }) : removed;
  };
}

/**
 * Builds the handler with which an Admin takes another member out of the workspace; leaving is how one takes oneself out.
 * @param dependencies The database and `[access]`.
 * @returns The handler.
 */
export function createMemberRemove(dependencies: MembershipDependencies): Handler<'memberRemove'> {
  return async (input, context) => {
    if (input.email === context.scope.email) {
      return err(problem(errors, 'error_member_own_role'));
    }
    const removed = await removeMember(dependencies, input.email, memberOf(context.scope) ?? null);
    return removed.ok ? ok({ removed: true, keysRemoved: removed.value }) : removed;
  };
}

/**
 * Builds the handler with which an Admin gives another member a workspace role; it applies at that member's next request. A member taken out before can be given a role again.
 * @param dependencies The database and `[access]`.
 * @returns The handler.
 */
export function createMemberRole(dependencies: MembershipDependencies): Handler<'memberRole'> {
  const { database, access } = dependencies;
  return async (input, context) => {
    if (input.email === context.scope.email) {
      return err(problem(errors, 'error_member_own_role'));
    }
    const changed = await transaction(database, async (open) => {
      const member = await memberByEmail(open, input.email);
      if (!member.ok) return member;
      const set = await setRole(open, access, member.value, {
        role: input.role,
        actor: memberOf(context.scope) ?? null,
      });
      return set.ok ? ok(member.value.last_seen_at) : set;
    });
    return changed.ok
      ? ok({
          email: input.email,
          role: input.role,
          lastSeenAt: changed.value?.toISOString() ?? null,
        })
      : changed;
  };
}
