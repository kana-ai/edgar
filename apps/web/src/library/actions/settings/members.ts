'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import type { Role } from '@edgar/configuration';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Gives a member a workspace role, which applies at their next request, then refreshes Settings.
 * @param email The member's email.
 * @param role The role.
 * @returns The member with their new role, or the server's refusal, such as not_found for an email that never signed in.
 */
export async function setMemberRole(
  email: string,
  role: Role,
): Promise<Outcome<OutputOf<'memberRole'>>> {
  const client = await requestClient();
  const outcome = await client.call('memberRole', { email, role });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Takes a member out of the workspace and retires their model keys, then refreshes Settings.
 * @param email The member's email.
 * @returns How many keys were retired, or the server's refusal, such as for the last Admin.
 */
export async function removeMember(email: string): Promise<Outcome<OutputOf<'memberRemove'>>> {
  const client = await requestClient();
  const outcome = await client.call('memberRemove', { email });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Invites an email that is not a member, replacing an invitation already waiting for it, then refreshes Settings.
 * @param email The email.
 * @param role The role the invitation gives.
 * @returns The invitation, or the server's refusal, such as conflict for someone already a member.
 */
export async function sendInvitation(
  email: string,
  role: Role,
): Promise<Outcome<OutputOf<'invitationCreate'>>> {
  const client = await requestClient();
  const outcome = await client.call('invitationCreate', { email, role });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Revokes the invitation waiting for an email, then refreshes Settings.
 * @param email The email.
 * @returns The revocation, or the server's refusal, such as not_found when none waits.
 */
export async function revokeInvitation(
  email: string,
): Promise<Outcome<OutputOf<'invitationRevoke'>>> {
  const client = await requestClient();
  const outcome = await client.call('invitationRevoke', { email });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
