'use server';

import { WorkspaceVariable, type InputOf, type Outcome, type OutputOf } from '@edgar/contracts';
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

/**
 * Checks one of the workspace's model keys with one small model call per value, then refreshes Settings; only an Admin may.
 * @param variable The variable the key is read from, as the page sent it.
 * @returns The key with its new test, never its value, or the refusal; a name that is no workspace variable is refused as invalid input.
 */
export async function testWorkspaceKey(
  variable: string,
): Promise<Outcome<OutputOf<'workspaceKeysTest'>>> {
  const keyId = WorkspaceVariable.safeParse(variable);
  if (!keyId.success) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        message: 'This is not a workspace key.',
        fix: 'Reload Settings.',
      },
    };
  }
  const client = await requestClient();
  const outcome = await client.call('workspaceKeysTest', { keyId: keyId.data });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Makes one of your personal access tokens for /mcp, then refreshes Settings; its text comes back this once and is kept nowhere here.
 * @param token The name and what the token may do.
 * @returns The token with its text, or the server's refusal.
 */
export async function makeToken(
  token: InputOf<'tokensCreate'>,
): Promise<Outcome<OutputOf<'tokensCreate'>>> {
  const client = await requestClient();
  const outcome = await client.call('tokensCreate', token);
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Revokes one of your personal access tokens at once, then refreshes Settings.
 * @param tokenId The token.
 * @returns The revoked token, or the server's refusal.
 */
export async function revokeToken(tokenId: string): Promise<Outcome<OutputOf<'tokensRevoke'>>> {
  const client = await requestClient();
  const outcome = await client.call('tokensRevoke', { tokenId });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Lets an MCP client connect to /mcp as you, then refreshes Settings, where it shows by its name; EDGAR keeps a one-time code and answers the address that returns it to the app.
 * @param connection The app's request, as the consent page checked it, and what its tokens may do.
 * @returns The address to send the browser to, or the server's refusal.
 */
export async function allowConnection(
  connection: InputOf<'connectionsAllow'>,
): Promise<Outcome<OutputOf<'connectionsAllow'>>> {
  const client = await requestClient();
  const outcome = await client.call('connectionsAllow', connection);
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
