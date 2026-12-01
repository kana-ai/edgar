import { createClient, type Client } from '@edgar/contracts';
import { cookies, headers } from 'next/headers';
import { chosenOf, startCookie, zoneCookie, type Chosen } from '#web/library/rules/preferences';
import { originOf, zoneOf } from './configuration';
import { forwarding } from './identity';

/**
 * Opens a client on edgard for the page request being served, carrying the IAP assertion that request came with; it runs only on the server.
 * @returns The client.
 */
export async function requestClient(): Promise<Client> {
  const incoming = await headers();
  return createClient({ origin: originOf(process.env), fetch: forwarding(incoming, fetch) });
}

/**
 * Reads what this request's browser chose in Preferences, against the workspace's zone; it runs only on the server.
 * @returns The zone times are shown in, the choices behind it and the start page.
 */
export async function requestChosen(): Promise<Chosen> {
  const jar = await cookies();
  return chosenOf(jar.get(zoneCookie)?.value, jar.get(startCookie)?.value, zoneOf(process.env));
}

/**
 * Reads the zone this request's times are shown in: the browser's choice, else the workspace's.
 * @returns The IANA zone name.
 */
export async function requestZone(): Promise<string> {
  return (await requestChosen()).zone;
}
