import { lookup } from 'node:dns/promises';
import { connect as connectPlain, type Socket } from 'node:net';
import { connect as connectSecure, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { err, fromPromise, fromThrowing, ok, type Result } from '@edgar/core';
import { publicAddress, siteHost } from './name';

/** What a live check found of one website: its host, and one line for each step. */
export interface LiveCheck {
  readonly host: string;
  readonly text: string;
}

/** Checks the website a failing resource names, read-only; undefined when its name is not a plain DNS name. */
export type SiteChecker = (name: string, signal: AbortSignal) => Promise<LiveCheck | undefined>;

/** Resolves a host to its IPv4 addresses, or says why it could not. */
export type Resolver = (
  host: string,
  signal: AbortSignal,
) => Promise<Result<readonly string[], string>>;

/** The status and Location of an HTTP answer. */
interface Head {
  readonly status: string;
  readonly location: string | undefined;
}

/** How long the whole check of one website may take, its steps side by side. */
const checkMilliseconds = 5000;

/** The most bytes of an answer read for its head. */
const headBytes = 16_384;

/** The longest Location reported. */
const locationCharacters = 200;

/** The error codes of a TLS handshake the site ended: an alert it sent, a version it chose outside the range offered, or a reset. */
const siteRefusals = /ALERT|^ERR_SSL_UNSUPPORTED_PROTOCOL$|^ECONNRESET$/;

/** The handshake errors that mean the certificate did not verify, after the protocol was agreed. */
const certificateFailures =
  /^CERT_|^DEPTH_ZERO_SELF_SIGNED_CERT$|^SELF_SIGNED_CERT_IN_CHAIN$|^UNABLE_TO_|^ERR_TLS_CERT_ALTNAME_INVALID$/;

/**
 * Reads the code of an error a socket or the resolver raised.
 * @param thrown What was raised.
 * @returns Its code, or unknown.
 */
function codeOf(thrown: unknown): string {
  const coded = typeof thrown === 'object' && thrown !== null && 'code' in thrown;
  return coded && typeof thrown.code === 'string' ? thrown.code : 'unknown';
}

/**
 * Resolves a host to its IPv4 addresses with the system resolver, once, within the signal.
 * shortcut: only IPv4 addresses are checked, so an IPv6-only website is not checked; resolve both families when one is listed.
 * @param host The host.
 * @param signal Ends the wait.
 * @returns The addresses, or the resolver's code.
 */
async function resolved(
  host: string,
  signal: AbortSignal,
): Promise<Result<readonly string[], string>> {
  const found = fromPromise(() => lookup(host, { all: true, family: 4 }), codeOf);
  const stopped = new Promise<Result<never, string>>((resolve) => {
    signal.addEventListener('abort', () => resolve(err('timed out')), { once: true });
  });
  const answer = await Promise.race([found, stopped]);
  return answer.ok ? ok(answer.value.map(({ address }) => address)) : answer;
}

/**
 * Opens a socket and waits until it is ready, failed or out of time; a socket that failed or ran out of time is closed.
 * @param open Opens the socket.
 * @param ready The event that says it is ready.
 * @param signal Ends the wait.
 * @returns The ready socket, or the error code.
 */
function opened<S extends Socket>(
  open: () => S,
  ready: 'connect' | 'secureConnect',
  signal: AbortSignal,
): Promise<Result<S, string>> {
  const made = fromThrowing(open, codeOf);
  if (!made.ok) return Promise.resolve(made);
  const socket = made.value;
  return new Promise((resolve) => {
    const finish = (result: Result<S, string>) => {
      signal.removeEventListener('abort', stop);
      if (!result.ok) socket.destroy();
      resolve(result);
    };
    const stop = () => finish(err('timed out'));
    socket.on('error', (error) => finish(err(codeOf(error))));
    socket.once(ready, () => finish(ok(socket)));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Reads the status and Location of an HTTP answer's head.
 * @param text The answer as read.
 * @returns The head, or undefined when the text is not an HTTP answer.
 */
function headIn(text: string): Head | undefined {
  const [line = '', ...fields] = text.split('\r\n');
  const status = /^HTTP\/\d(?:\.\d)? (\d{3})/.exec(line)?.[1];
  if (status === undefined) return undefined;
  const location = fields.find((field) => /^location:/i.test(field));
  return { status, location: location?.slice('location:'.length).trim() };
}

/**
 * Sends HEAD / on an open socket and reads the head of the answer, then closes the socket.
 * @param socket The open socket.
 * @param host The Host header.
 * @param signal Ends the wait.
 * @returns The head, or why there is none.
 */
function headOf(socket: Socket, host: string, signal: AbortSignal): Promise<Result<Head, string>> {
  return new Promise((resolve) => {
    let text = '';
    const finish = (result: Result<Head, string>) => {
      signal.removeEventListener('abort', stop);
      socket.destroy();
      resolve(result);
    };
    const stop = () => finish(err('timed out'));
    const read = () => {
      const head = headIn(text);
      finish(head === undefined ? err('not an HTTP answer') : ok(head));
    };
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString('latin1');
      if (text.includes('\r\n\r\n') || text.length >= headBytes) read();
    });
    socket.on('end', read);
    socket.on('error', (error) => finish(err(codeOf(error))));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    socket.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
  });
}

/**
 * Reads a certificate date as a day.
 * @param text The date as the certificate gives it.
 * @returns The day in ISO form, or unknown.
 */
function dayOf(text: string): string {
  const time = Date.parse(text);
  return Number.isNaN(time) ? 'unknown' : new Date(time).toISOString().slice(0, 10);
}

/**
 * Describes the TLS handshake of a socket that verified the certificate: its protocol and until when the certificate is valid.
 * @param socket The ready socket.
 * @returns The line.
 */
function handshakeOf(socket: TLSSocket): string {
  const until = dayOf(socket.getPeerCertificate().valid_to);
  return `https on port 443: ${socket.getProtocol() ?? 'unknown protocol'}; the certificate chain verifies; the certificate is valid until ${until}.`;
}

/**
 * Says why an https handshake failed: the certificate did not verify, named by its code, or the connection failed.
 * @param code The error code of the handshake.
 * @returns The line.
 */
export function httpsFailure(code: string): string {
  return certificateFailures.test(code)
    ? `https on port 443: the certificate chain does not verify (${code}).`
    : `https on port 443: could not connect: ${code}.`;
}

/**
 * Checks https: the handshake on port 443 with the certificate verified, then HEAD / on the same connection, reporting where it redirects; a certificate that does not verify ends the handshake, and its code is reported.
 * @param address The address to connect to.
 * @param host The host, for the certificate and the Host header.
 * @param signal Ends the check.
 * @returns The lines.
 */
async function httpsLines(
  address: string,
  host: string,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const options = { host: address, port: 443, servername: host };
  const socket = await opened(() => connectSecure(options), 'secureConnect', signal);
  if (!socket.ok) return [httpsFailure(socket.error)];
  const handshake = handshakeOf(socket.value);
  const head = await headOf(socket.value, host, signal);
  if (!head.ok) return [handshake, `https HEAD /: no answer: ${head.error}.`];
  const { status, location } = head.value;
  const target = location === undefined ? undefined : URL.parse(location, `https://${host}/`)?.host;
  return [
    handshake,
    `https HEAD /: ${status}${target === undefined ? '' : `, to host ${target}`}.`,
  ];
}

/**
 * Says what a TLS 1.0 and 1.1 handshake found: accepted, also when only the certificate failed to verify, since that comes after the protocol was agreed; refused by the site; or not tested when the failure is on this side, such as no old protocol or cipher available here.
 * @param outcome The protocol the site accepted, or the error code of the handshake.
 * @returns The answer.
 */
export function oldTlsAnswer(outcome: Result<string, string>): string {
  if (outcome.ok) return `accepted (${outcome.value})`;
  if (certificateFailures.test(outcome.error))
    return `accepted, though the certificate does not verify (${outcome.error})`;
  return siteRefusals.test(outcome.error)
    ? `refused by the site (${outcome.error})`
    : `not tested (${outcome.error})`;
}

/**
 * Checks whether the site still accepts TLS 1.0 or 1.1; it sets no cipher string, since Bun's TLS refuses OpenSSL's `@SECLEVEL` with ERR_SSL_INVALID_COMMAND.
 * @param address The address to connect to.
 * @param host The host, for the handshake.
 * @param signal Ends the check.
 * @returns The line.
 */
async function oldTlsLine(address: string, host: string, signal: AbortSignal): Promise<string> {
  const options: ConnectionOptions = {
    host: address,
    port: 443,
    servername: host,
    minVersion: 'TLSv1',
    maxVersion: 'TLSv1.1',
  };
  const socket = await opened(() => connectSecure(options), 'secureConnect', signal);
  const outcome = socket.ok ? ok(socket.value.getProtocol() ?? 'unknown protocol') : socket;
  if (socket.ok) socket.value.destroy();
  return `TLS 1.0 and 1.1: ${oldTlsAnswer(outcome)}.`;
}

/**
 * Checks http: HEAD / on port 80, reporting its status and Location.
 * @param address The address to connect to.
 * @param host The Host header.
 * @param signal Ends the check.
 * @returns The line.
 */
async function httpLine(address: string, host: string, signal: AbortSignal): Promise<string> {
  const socket = await opened(() => connectPlain({ host: address, port: 80 }), 'connect', signal);
  if (!socket.ok) return `http on port 80: could not connect: ${socket.error}.`;
  const head = await headOf(socket.value, host, signal);
  if (!head.ok) return `http HEAD /: no answer: ${head.error}.`;
  const { status, location } = head.value;
  const target = location === undefined ? '' : `, to ${location.slice(0, locationCharacters)}`;
  return `http HEAD /: ${status}${target}.`;
}

/**
 * Checks a host whose name passed: resolves it once, refuses any local address, and connects only to the address resolved, so a second answer of its DNS cannot move the check.
 * @param host The host.
 * @param resolve The resolver.
 * @param signal Ends the check.
 * @returns The text, one line for each step; no timing, so it changes only when the site does.
 */
async function checkedText(host: string, resolve: Resolver, signal: AbortSignal): Promise<string> {
  const addresses = await resolve(host, signal);
  if (!addresses.ok) return `Not checked: the name did not resolve (${addresses.error}).`;
  const [address] = addresses.value;
  if (address === undefined) return 'Not checked: the name has no IPv4 address.';
  if (!addresses.value.every(publicAddress))
    return 'Not checked: the name resolves to a private, loopback or link-local address.';
  const [https, old, http] = await Promise.all([
    httpsLines(address, host, signal),
    oldTlsLine(address, host, signal),
    httpLine(address, host, signal),
  ]);
  return [...https, old, http].join('\n');
}

/**
 * Builds the checker of the websites failing resources name: https, old TLS and http, read-only, within five seconds a site; a failed step is a line of the text, never a failure. It reaches only a listed website or its www. name, and checks nothing at all when none is listed.
 * @param websites The websites a person listed on the mount.
 * @param resolve Resolves a host; the system resolver by default.
 * @returns The checker.
 */
export function siteChecker(
  websites: readonly string[],
  resolve: Resolver = resolved,
): SiteChecker {
  const listed = websites.flatMap((website) => siteHost(website) ?? []);
  return async (name, signal) => {
    const host = siteHost(name);
    if (host === undefined || listed.length === 0) return undefined;
    if (!listed.some((website) => host === website || host === `www.${website}`))
      return { host, text: `Not checked: ${host} is not in this mount's websites.` };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(checkMilliseconds)]);
    return { host, text: await checkedText(host, resolve, deadline) };
  };
}
