import { z } from 'zod';

/** The environment the web server reads; every other variable is ignored. */
type Environment = Readonly<Record<string, string | undefined>>;

const Origin = z.url({ protocol: /^https?$/ });

/**
 * Reads the origin edgard answers on; a missing or wrong value is a deploy mistake, so it throws.
 * @param environment The process environment.
 * @returns The origin, such as `http://127.0.0.1:7070`.
 */
export function originOf(environment: Environment): string {
  const parsed = Origin.safeParse(environment['EDGAR_API_ORIGIN']);
  if (!parsed.success) {
    throw new Error('EDGAR_API_ORIGIN must be the http or https origin edgard answers on.');
  }
  return parsed.data;
}

/**
 * Reads the workspace's time zone, UTC when unset; an unknown zone is a deploy mistake, so it throws. A browser may choose its own in Preferences.
 * @param environment The process environment.
 * @returns The IANA zone name.
 */
export function zoneOf(environment: Environment): string {
  const zone = environment['EDGAR_TIME_ZONE'] ?? 'UTC';
  if (!isZone(zone)) {
    throw new Error('EDGAR_TIME_ZONE must be an IANA time zone, such as Europe/Paris.');
  }
  return zone;
}

/**
 * Tells whether times can be shown in a zone.
 * @param zone The IANA zone name.
 * @returns True for UTC and every zone the runtime knows.
 */
export function isZone(zone: string): boolean {
  return zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone);
}
