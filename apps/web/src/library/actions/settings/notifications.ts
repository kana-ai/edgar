'use server';

import type { InputOf, Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Turns one event on or off in one place for you, then refreshes Settings.
 * @param choice The event, the place, and whether it is on, as the page sent them.
 * @returns Your notifications with the change, or the server's refusal; a choice the route does not take is refused as invalid input.
 */
export async function setNotify(
  choice: InputOf<'accountNotificationsWhen'>,
): Promise<Outcome<OutputOf<'accountNotificationsWhen'>>> {
  const client = await requestClient();
  const outcome = await client.call('accountNotificationsWhen', choice);
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Links your Slack account by the address you signed in with, then refreshes Settings.
 * @returns Your notifications with Slack linked, or the refusal, such as no Slack account using that address.
 */
export async function linkSlack(): Promise<Outcome<OutputOf<'accountSlackLink'>>> {
  const client = await requestClient();
  const outcome = await client.call('accountSlackLink', {});
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Unlinks your Slack account, then refreshes Settings.
 * @returns Your notifications with Slack unlinked, or the server's refusal.
 */
export async function unlinkSlack(): Promise<Outcome<OutputOf<'accountSlackUnlink'>>> {
  const client = await requestClient();
  const outcome = await client.call('accountSlackUnlink', {});
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Sends you a test email at the address you signed in with.
 * @returns Where it went, or the refusal when no email can be sent now.
 */
export async function testEmail(): Promise<Outcome<OutputOf<'accountNotificationsTest'>>> {
  const client = await requestClient();
  return client.call('accountNotificationsTest', {});
}
