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
import type { AccessSection } from '@edgar/configuration';
import {
  memberRow,
  parseRow,
  read,
  transaction,
  type Database,
  type DatabaseTransaction,
} from '@edgar/database';
import { errors } from '../error';
import { holdsAnyRole, rolesOf, type Roles } from '../scope/grants';
import { seedRoles, storedRoles } from '../scope/stored';

/** A signed-in member: their id, and the roles they hold now. */
export interface ResolvedMember {
  readonly id: MemberId;
  readonly roles: Roles;
}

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
 * Inserts the member when edgar.toml gives their email a role and no unique key already holds it, then reads it by identity and moves its email when the account's email changed; someone with no role and no row is refused and nothing is written.
 * @param open The open transaction.
 * @param identity The verified identity.
 * @param access The parsed `[access]` section, the seed of a new member's roles.
 * @returns The member row, or why it cannot be resolved.
 */
async function findOrCreate(
  open: DatabaseTransaction,
  identity: VerifiedIdentity,
  access: AccessSection,
): Promise<Result<unknown, Problem>> {
  const seeded = holdsAnyRole(rolesOf(access, identity.email));
  const inserted = seeded
    ? await open
        .insertInto('members')
        .values({ identity: identity.subject, email: identity.email, display_name: identity.email })
        .onConflict((conflict) => conflict.doNothing())
        .returningAll()
        .executeTakeFirst()
    : undefined;
  if (inserted !== undefined) return ok(inserted);
  const existing = await open
    .selectFrom('members')
    .selectAll()
    .where('identity', '=', identity.subject)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (existing === undefined) {
    const claimed = await claimInvitation(open, identity);
    if (claimed !== undefined) return ok(claimed);
    if (!seeded) return err(problem(errors, 'error_access_no_role', { email: identity.email }));
    return err(await refusal(open, identity));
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
 * Asks the workspace's membership gate about an identity that is not yet a member; an active member is not asked again, and someone edgar.toml gives no role is refused before the gate is asked.
 * shortcut: costs one more read on every request while a gate is mounted; fold it into the member lookup if that read shows in request latency.
 * @param database The typed database.
 * @param identity The verified identity.
 * @param access The parsed `[access]` section.
 * @param gate The workspace's membership gate.
 * @returns Nothing when the identity may go on, else the gate's refusal, `error_access_no_role`, or the database failure.
 */
async function admitNew(
  database: Database,
  identity: VerifiedIdentity,
  access: AccessSection,
  gate: MembershipGate,
): Promise<Result<undefined, Problem>> {
  const intent = await intentOf(database, identity);
  if (!intent.ok) return intent;
  if (intent.value === undefined) return ok(undefined);
  if (intent.value === 'join' && !holdsAnyRole(rolesOf(access, identity.email))) {
    return err(problem(errors, 'error_access_no_role', { email: identity.email }));
  }
  return gate.admit(identity, intent.value);
}

/**
 * Finds or creates the member row of an identity, stores the roles edgar.toml gives them when none are stored yet, and reads their roles.
 * @param open The open transaction.
 * @param identity The verified identity.
 * @param access The parsed `[access]` section, the seed.
 * @returns The member's id and roles, or why it cannot be resolved.
 */
async function resolveIn(
  open: DatabaseTransaction,
  identity: VerifiedIdentity,
  access: AccessSection,
): Promise<Result<ResolvedMember, Problem>> {
  const found = await findOrCreate(open, identity, access);
  if (!found.ok) return found;
  const row = parseRow(memberRow, 'members', identity.subject, found.value);
  if (!row.ok) return row;
  await seedRoles(open, row.value, access);
  return ok({ id: row.value.id, roles: await storedRoles(open, row.value, access) });
}

/**
 * Finds the member of a verified identity, creating it on first sign-in and following an email change; an email another identity holds is refused, never relinked, and a member with no role is refused.
 * @param database The typed database.
 * @param identity The verified identity.
 * @param access The parsed `[access]` section: the roles of anyone whose roles the database does not hold yet.
 * @param gate The workspace's membership gate, asked before an identity becomes a member; undefined when no extension provides one.
 * @returns The member's id and roles, the gate's refusal, `error_access_no_role`, `error_access_email_taken`, or the database failure.
 */
export async function resolveMember(
  database: Database,
  identity: VerifiedIdentity,
  access: AccessSection,
  gate?: MembershipGate,
): Promise<Result<ResolvedMember, Problem>> {
  if (gate !== undefined) {
    const admitted = await admitNew(database, identity, access, gate);
    if (!admitted.ok) return admitted;
  }
  const found = await transaction(database, (open) => resolveIn(open, identity, access));
  if (!found.ok) return found;
  return holdsAnyRole(found.value.roles)
    ? found
    : err(problem(errors, 'error_access_no_role', { email: identity.email }));
}
