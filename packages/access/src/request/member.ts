import {
  err,
  ok,
  problem,
  type MemberId,
  type MembershipGate,
  type MembershipIntent,
  type Problem,
  type Result,
  type VerifiedIdentity,
} from '@edgar/core';
import {
  memberRow,
  parseRow,
  read,
  transaction,
  type Database,
  type DatabaseTransaction,
} from '@edgar/database';
import { errors } from '../error';

/**
 * The placeholder identity of a member an admin set up before their first sign-in; no identity provider issues it.
 * @param email The member's email, lower-cased.
 * @returns The placeholder that sign-in with that verified email claims.
 */
export function invitedIdentity(email: string): string {
  return `invited:${email}`;
}

/**
 * Gives the member set up for a verified email its real identity at their first sign-in.
 * @param open The open transaction.
 * @param identity The verified identity.
 * @returns The claimed row, or undefined when no invitation waits for that email.
 */
function claimInvitation(open: DatabaseTransaction, identity: VerifiedIdentity): Promise<unknown> {
  return open
    .updateTable('members')
    .set({ identity: identity.subject })
    .where('email', '=', identity.email)
    .where('identity', '=', invitedIdentity(identity.email))
    .where('archived_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

/**
 * Refuses an identity whose email another active identity holds; anything else that left no row is a lost race.
 * @param open The open transaction.
 * @param identity The verified identity.
 * @returns `error_access_email_taken` when another identity holds the email, else `error_access_member_unresolved`.
 */
async function refusal(open: DatabaseTransaction, identity: VerifiedIdentity): Promise<Problem> {
  const holder = await open
    .selectFrom('members')
    .select('identity')
    .where('email', '=', identity.email)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  return holder !== undefined && holder.identity !== identity.subject
    ? problem(errors, 'error_access_email_taken', { email: identity.email })
    : problem(errors, 'error_access_member_unresolved');
}

/**
 * Inserts the member unless any unique key already holds it, then reads it by identity and moves its email when the account's email changed.
 * @param open The open transaction.
 * @param identity The verified identity.
 * @returns The member row, or why it cannot be resolved.
 */
async function findOrCreate(
  open: DatabaseTransaction,
  identity: VerifiedIdentity,
): Promise<Result<unknown, Problem>> {
  const inserted = await open
    .insertInto('members')
    .values({ identity: identity.subject, email: identity.email, display_name: identity.email })
    .onConflict((conflict) => conflict.doNothing())
    .returningAll()
    .executeTakeFirst();
  if (inserted !== undefined) return ok(inserted);
  const existing = await open
    .selectFrom('members')
    .selectAll()
    .where('identity', '=', identity.subject)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (existing === undefined) {
    const claimed = await claimInvitation(open, identity);
    return claimed === undefined ? err(await refusal(open, identity)) : ok(claimed);
  }
  if (existing.email === identity.email) return ok(existing);
  const moved = await open
    .updateTable('members')
    .set({ email: identity.email })
    .where('id', '=', existing.id)
    .where((builder) =>
      builder.not(
        builder.exists(
          builder
            .selectFrom('members as holder')
            .select('holder.id')
            .where('holder.email', '=', identity.email)
            .where('holder.archived_at', 'is', null),
        ),
      ),
    )
    .returningAll()
    .executeTakeFirst();
  return moved === undefined ? err(await refusal(open, identity)) : ok(moved);
}

/**
 * Says why a verified identity would become a member, or that it already is one.
 * @param database The typed database.
 * @param identity The verified identity.
 * @returns `accept_invitation` when an invitation waits for its email, `join` when none does, undefined when the identity is already an active member.
 */
async function intentOf(
  database: Database,
  identity: VerifiedIdentity,
): Promise<Result<MembershipIntent | undefined, Problem>> {
  return read(database, async (reader) => {
    const rows = await reader
      .selectFrom('members')
      .select('identity')
      .where('identity', 'in', [identity.subject, invitedIdentity(identity.email)])
      .where('archived_at', 'is', null)
      .execute();
    if (rows.some((row) => row.identity === identity.subject)) return undefined;
    return rows.length > 0 ? 'accept_invitation' : 'join';
  });
}

/**
 * Asks the workspace's membership gate about an identity that is not yet a member; an active member is not asked again.
 * shortcut: costs one more read on every request while a gate is mounted; fold it into the member lookup if that read shows in request latency.
 * @param database The typed database.
 * @param identity The verified identity.
 * @param gate The workspace's membership gate.
 * @returns Nothing when the identity may go on, else the gate's refusal or the database failure.
 */
async function admitNew(
  database: Database,
  identity: VerifiedIdentity,
  gate: MembershipGate,
): Promise<Result<undefined, Problem>> {
  const intent = await intentOf(database, identity);
  if (!intent.ok) return intent;
  return intent.value === undefined ? ok(undefined) : gate.admit(identity, intent.value);
}

/**
 * Finds the member of a verified identity, creating it on first sign-in and following an email change; an email another identity holds is refused, never relinked.
 * @param database The typed database.
 * @param identity The verified identity.
 * @param gate The workspace's membership gate, asked before an identity becomes a member; undefined when no extension provides one.
 * @returns The member's id, the gate's refusal, `error_access_email_taken`, or the database failure.
 */
export async function resolveMember(
  database: Database,
  identity: VerifiedIdentity,
  gate?: MembershipGate,
): Promise<Result<MemberId, Problem>> {
  if (gate !== undefined) {
    const admitted = await admitNew(database, identity, gate);
    if (!admitted.ok) return admitted;
  }
  const found = await transaction(database, (open) => findOrCreate(open, identity));
  if (!found.ok) return found;
  const row = parseRow(memberRow, 'members', identity.subject, found.value);
  return row.ok ? ok(row.value.id) : row;
}
