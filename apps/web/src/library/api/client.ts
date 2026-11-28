import { createClient, type Client } from '@edgar/contracts';
import { headers } from 'next/headers';
import { originOf } from './configuration';
import { forwarding } from './identity';

/**
 * Opens a client on edgard for the page request being served, carrying the IAP assertion that request came with; it runs only on the server.
 * @returns The client.
 */
export async function requestClient(): Promise<Client> {
  const incoming = await headers();
  return createClient({ origin: originOf(process.env), fetch: forwarding(incoming, fetch) });
}
