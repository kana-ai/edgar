import { createHash } from 'node:crypto';
import { err, fromPromise, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import { expiresSoon, loginSecrets, type ChatgptLogin } from './login';
import {
  inspectKey,
  secretMark,
  type Authorized,
  type CredentialKind,
  type CredentialStore,
} from '../proxy/credentials';

/** One credential a session may send: a stored one with its id, or a workspace one with none; for a stored ChatGPT login the value is its access token. */
export interface Candidate {
  readonly id: string | undefined;
  readonly kind: CredentialKind;
  readonly value: string;
  readonly limited: boolean;
  readonly login?: ChatgptLogin;
}

/** The renewals of stored ChatGPT logins in flight, by credential id; one per worker, so one refresh token is sent once at a time. */
export type Renewals = Map<string, Promise<Result<ChatgptLogin, Problem>>>;

/** A credential the workspace environment holds, in the order the workspace lists it. */
export interface WorkspaceCredential {
  readonly kind: CredentialKind;
  readonly value: string;
}

/** When each workspace subscription token that was limited or refused may be tried again, in milliseconds, keyed by a hash of its value; one per worker, in memory only. */
export type Rests = Map<string, number>;

/** What a provider's answer does to a stored credential. */
export type Mark =
  | { readonly state: 'active' }
  | { readonly state: 'broken' }
  | { readonly state: 'limited'; readonly until: Date };

/** What a rotating store reads and writes: the stored candidates in order, the workspace credentials, the marks, who paid, the renewal of a stored ChatGPT login that saves it before it is used, the renewals in flight, the rests of workspace subscription tokens, and the hosts whose limits hold per model. */
export interface RotationPorts {
  readonly perModel?: (host: string) => boolean;
  readonly candidates: (host: string) => Promise<Result<readonly Candidate[], Problem>>;
  readonly workspace: (host: string) => readonly WorkspaceCredential[];
  readonly mark: (id: string, mark: Mark) => Promise<Result<void, Problem>>;
  readonly renew: (id: string, login: ChatgptLogin) => Promise<Result<ChatgptLogin, Problem>>;
  readonly renewals: Renewals;
  readonly paid: (id: string, requestKey: string) => Promise<Result<void, Problem>>;
  readonly lost: (failure: Problem) => void;
  readonly seen: Set<string>;
  readonly rests: Rests;
  readonly now: () => number;
}

/** How long a limited credential rests when the provider gives no reset, in milliseconds. */
export const defaultRest = 60_000;

/** The longest rest a reset header may ask for, a week, so a wrong header cannot park a credential for good. */
const longestRest = 604_800_000;

/**
 * Reads a Go-style duration such as `6m0s` or `20ms`, as OpenAI's reset headers send it.
 * @param text The header value.
 * @returns Milliseconds, or undefined when it is not a duration.
 */
function duration(text: string): number | undefined {
  const units: Readonly<Record<string, number>> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (parts.length === 0 || parts.map((part) => part[0]).join('') !== text) return undefined;
  return parts.reduce((total, part) => total + Number(part[1]) * (units[part[2] ?? ''] ?? 0), 0);
}

/**
 * Reads when a limited credential may be tried again: retry-after (seconds or a date), Anthropic's unified reset (Unix seconds), Anthropic's per-limit resets (dates), then OpenAI's reset durations; else one minute.
 * @param headers The provider's answer headers.
 * @param now The current time, in milliseconds.
 * @returns The time the credential rests until, at most a week away.
 */
export function limitedUntil(headers: Headers, now: number): Date {
  const read = (name: string, parse: (text: string) => number): number | undefined => {
    const text = headers.get(name);
    const value = text === null ? Number.NaN : parse(text.trim());
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const retry = (text: string) =>
    /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  const rest =
    read('retry-after', retry) ??
    read('anthropic-ratelimit-unified-reset', (text) => Number(text) * 1000 - now) ??
    read('anthropic-ratelimit-requests-reset', (text) => Date.parse(text) - now) ??
    read('anthropic-ratelimit-tokens-reset', (text) => Date.parse(text) - now) ??
    read('x-ratelimit-reset-requests', (text) => duration(text) ?? Number.NaN) ??
    read('x-ratelimit-reset-tokens', (text) => duration(text) ?? Number.NaN) ??
    defaultRest;
  return new Date(now + Math.min(rest, longestRest));
}

/**
 * Names a workspace token by a hash of its value, so its rest never holds the value.
 * @param value The token.
 * @returns The SHA-256 of the value, in hex.
 */
function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Names the rest of a credential on one model, for a host whose limits hold per model.
 * @param candidate The credential.
 * @param model The model.
 * @returns The key its rest on that model is kept under, a hash of the value and the model.
 */
function modelRest(candidate: Candidate, model: string): string {
  return `${fingerprint(candidate.value)}:${model}`;
}

/**
 * Lists the credentials a request may try, each once: stored subscription tokens, workspace subscription tokens that do not rest, stored API keys, then workspace API keys; a credential resting on the request's model is left out.
 * @param ports The store's ports.
 * @param host The upstream host.
 * @param model The request's model, when the proxy knows it.
 * @returns The candidates, or `error_credential_missing` when none is left.
 */
async function chainOf(
  ports: RotationPorts,
  host: string,
  model: string | undefined,
): Promise<Result<Candidate[], Problem>> {
  const stored = await ports.candidates(host);
  if (!stored.ok) return stored;
  const workspace = ports.workspace(host).map((entry): Candidate => ({
    id: undefined,
    kind: entry.kind,
    value: entry.value,
    limited: false,
  }));
  for (const candidate of [...stored.value, ...workspace])
    for (const secret of candidate.login === undefined
      ? [candidate.value]
      : loginSecrets(candidate.login))
      ports.seen.add(secret);
  const now = ports.now();
  const awake = (candidate: Candidate) =>
    (ports.rests.get(fingerprint(candidate.value)) ?? 0) <= now;
  const fresh = (candidate: Candidate) =>
    model === undefined || (ports.rests.get(modelRest(candidate, model)) ?? 0) <= now;
  const of = (list: readonly Candidate[], kind: CredentialKind) =>
    list.filter((candidate) => candidate.kind === kind);
  const ordered = [
    ...of(stored.value, 'subscription'),
    ...of(workspace, 'subscription').filter(awake),
    ...of(stored.value, 'api_key'),
    ...of(workspace, 'api_key'),
  ];
  const chain = ordered.filter(
    (candidate, index) =>
      fresh(candidate) && ordered.findIndex((other) => other.value === candidate.value) === index,
  );
  return chain.length > 0 ? ok(chain) : err(problem(errors, 'error_credential_missing', { host }));
}

/**
 * Writes a mark or a payer, reporting a failure without failing the request it belongs to.
 * @param ports The store's ports.
 * @param written The write.
 * @returns Once written or reported.
 */
async function note(ports: RotationPorts, written: Promise<Result<void, Problem>>): Promise<void> {
  const result = await written;
  if (!result.ok) ports.lost(result.error);
}

/**
 * Rests a candidate the provider limited or refused: a stored one is marked in the database, a workspace subscription token rests in memory until its reset, or for the longest rest when refused.
 * @param ports The store's ports.
 * @param candidate The candidate.
 * @param mark What the answer did to it.
 * @returns Once marked.
 */
async function park(ports: RotationPorts, candidate: Candidate, mark: Mark): Promise<void> {
  if (candidate.id !== undefined) await note(ports, ports.mark(candidate.id, mark));
  else if (candidate.kind === 'subscription')
    ports.rests.set(
      fingerprint(candidate.value),
      mark.state === 'limited' ? mark.until.getTime() : ports.now() + longestRest,
    );
}

/**
 * Rests a candidate after a 429 or a 401: on a host whose limits hold per model, a 429 rests it in memory on the request's model only, so another model, such as a fallback, may still use it; anything else is parked as before.
 * @param ports The store's ports.
 * @param candidate The candidate.
 * @param mark What the answer did to it.
 * @param call The request, with its host and model.
 * @returns Once rested.
 * shortcut: a rest on one model lives in this worker's memory only, so each worker meets a model's limit once; record it with the credential if that costs too many requests.
 */
async function rest(
  ports: RotationPorts,
  candidate: Candidate,
  mark: Mark,
  call: Call,
): Promise<void> {
  if (mark.state === 'limited' && call.model !== undefined && ports.perModel?.(call.host) === true)
    ports.rests.set(modelRest(candidate, call.model), mark.until.getTime());
  else await park(ports, candidate, mark);
}

/**
 * Drops an answer's body unread, so its connection is freed.
 * @param response The answer.
 * @returns Once dropped.
 */
async function drop(response: Response): Promise<void> {
  await fromPromise(
    async () => response.body?.cancel(),
    (thrown) => thrown,
  );
}

/**
 * Renews a stored ChatGPT login, one renewal per credential at a time: a request that finds one in flight waits for it instead of sending the same refresh token again.
 * @param ports The store's ports.
 * @param id The credential.
 * @param login The login as the request read it.
 * @returns The renewed login, or why it could not be renewed.
 */
function renewOnce(
  ports: RotationPorts,
  id: string,
  login: ChatgptLogin,
): Promise<Result<ChatgptLogin, Problem>> {
  const running = ports.renewals.get(id);
  if (running !== undefined) return running;
  const started = ports.renew(id, login).finally(() => {
    ports.renewals.delete(id);
  });
  ports.renewals.set(id, started);
  return started;
}

/**
 * Brings a candidate's ChatGPT login up to date: renewed when its access token expires within five minutes, or when forced after a 401; every new token is redacted from then on, and any other candidate is returned as it is.
 * @param ports The store's ports.
 * @param candidate The candidate.
 * @param force Whether to renew whatever its expiry.
 * @returns The candidate to send, or why its login could not be renewed.
 */
async function current(
  ports: RotationPorts,
  candidate: Candidate,
  force: boolean,
): Promise<Result<Candidate, Problem>> {
  const { id, login } = candidate;
  if (id === undefined || login === undefined || (!force && !expiresSoon(login, ports.now())))
    return ok(candidate);
  const renewed = await renewOnce(ports, id, login);
  if (!renewed.ok) return renewed;
  for (const secret of loginSecrets(renewed.value)) ports.seen.add(secret);
  return ok({ ...candidate, value: renewed.value.accessToken, login: renewed.value });
}

/** What a request needs to be sent: the upstream host, the sender, the request key and the model it names. */
interface Call {
  readonly host: string;
  readonly send: Authorized;
  readonly requestKey: string | undefined;
  readonly model: string | undefined;
}

/**
 * Sends a request once with a candidate, with the account of a ChatGPT login.
 * @param candidate The candidate.
 * @param call The request.
 * @returns The answer, or `error_upstream_unreachable`.
 */
async function sendWith(candidate: Candidate, call: Call): Promise<Result<Response, Problem>> {
  const sent = await fromPromise(
    () => call.send(candidate.value, candidate.kind, candidate.login?.accountId),
    (thrown) => thrown,
  );
  return sent.ok
    ? ok(sent.value)
    : err(problem(errors, 'error_upstream_unreachable', { host: call.host }));
}

/**
 * Sends a request with a candidate; a ChatGPT login answered with a 401 is renewed and sent once more, since its access token can end before its expiry.
 * @param ports The store's ports.
 * @param candidate The candidate.
 * @param call The request.
 * @returns The candidate as last sent with its answer, or `error_upstream_unreachable`.
 */
async function deliver(
  ports: RotationPorts,
  candidate: Candidate,
  call: Call,
): Promise<Result<{ readonly candidate: Candidate; readonly response: Response }, Problem>> {
  const first = await sendWith(candidate, call);
  if (!first.ok) return first;
  if (first.value.status !== 401 || candidate.login === undefined)
    return ok({ candidate, response: first.value });
  const renewed = await current(ports, candidate, true);
  if (!renewed.ok) return ok({ candidate, response: first.value });
  await drop(first.value);
  const second = await sendWith(renewed.value, call);
  return second.ok ? ok({ candidate: renewed.value, response: second.value }) : second;
}

/**
 * Sends a request with the first candidate; a 429 rests it until its reset and a 401 marks it broken, and either is sent again with the next candidate, since the provider did not process it, until the chain ends. A ChatGPT login whose renewal is refused is marked broken, and one that cannot be renewed now is skipped.
 * @param ports The store's ports.
 * @param chain The candidates left.
 * @param call The host, the sender and the request key.
 * @returns The provider's answer, or why it could not be reached.
 */
async function attempt(
  ports: RotationPorts,
  chain: readonly Candidate[],
  call: Call,
): Promise<Result<Response, Problem>> {
  const [next, ...others] = chain;
  if (next === undefined)
    return err(problem(errors, 'error_credential_missing', { host: call.host }));
  const ready = await current(ports, next, false);
  if (!ready.ok) {
    if (ready.error.code === 'error_credential_refused')
      await park(ports, next, { state: 'broken' });
    return others.length === 0 ? ready : attempt(ports, others, call);
  }
  const sent = await deliver(ports, ready.value, call);
  if (!sent.ok) return sent;
  const { candidate, response } = sent.value;
  const mark: Mark | undefined =
    response.status === 429
      ? { state: 'limited', until: limitedUntil(response.headers, ports.now()) }
      : response.status === 401
        ? { state: 'broken' }
        : undefined;
  if (mark === undefined) {
    if (candidate.id !== undefined && candidate.limited)
      await note(ports, ports.mark(candidate.id, { state: 'active' }));
    if (candidate.id !== undefined && call.requestKey !== undefined)
      await note(ports, ports.paid(candidate.id, call.requestKey));
    return ok(response);
  }
  await rest(ports, candidate, mark, call);
  if (others.length === 0) return ok(response);
  await drop(response);
  return attempt(ports, others, call);
}

/**
 * Builds the credential store of one session: subscriptions first (stored Claude tokens and ChatGPT logins, then the workspace's tokens), and API keys last, rotating past each limited or broken one.
 * @param ports What the store reads and writes.
 * @returns The store; it refuses to serialize or print its credentials.
 */
export function rotatingStore(ports: RotationPorts): CredentialStore {
  const store = {
    use: async (
      host: string,
      send: Authorized,
      requestKey?: string,
      model?: string,
    ): Promise<Result<Response, Problem>> => {
      const chain = await chainOf(ports, host, model);
      return chain.ok ? attempt(ports, chain.value, { host, send, requestKey, model }) : chain;
    },
    secrets: () => [...ports.seen],
    toJSON: () => secretMark,
    [inspectKey]: () => secretMark,
  };
  return store;
}
