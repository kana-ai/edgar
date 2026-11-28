'use server';

import type { InputOf, Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Stores one of your model keys once one small model call proves it works, then refreshes Settings; the value goes to the server once and never comes back.
 * @param key The provider, the kind, the value and whether teammates' runs may use it.
 * @returns The stored key without its value, or the server's refusal.
 */
export async function addKey(
  key: InputOf<'credentialsAdd'>,
): Promise<Outcome<OutputOf<'credentialsAdd'>>> {
  const client = await requestClient();
  const outcome = await client.call('credentialsAdd', key);
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Checks one of your model keys with one small model call and records what it found, then refreshes Settings.
 * @param credentialId The key.
 * @returns The key with its new state, or the server's refusal.
 */
export async function testKey(credentialId: string): Promise<Outcome<OutputOf<'credentialsTest'>>> {
  const client = await requestClient();
  const outcome = await client.call('credentialsTest', { credentialId });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Retires one of your model keys so no run uses it again, then refreshes Settings.
 * @param credentialId The key.
 * @returns The retired key, or the server's refusal.
 */
export async function removeKey(
  credentialId: string,
): Promise<Outcome<OutputOf<'credentialsRemove'>>> {
  const client = await requestClient();
  const outcome = await client.call('credentialsRemove', { credentialId });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
