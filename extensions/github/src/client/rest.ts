import {
  err,
  fromPromise,
  fromThrowing,
  isBackground,
  ok,
  problem,
  type Fetcher,
  type ProviderError,
  type RepositoryName,
  type Result,
  type Secret,
} from '@edgar/core';
import { resourceOf, type QuotaGate, type QuotaMeter } from './quota';
import { z } from 'zod';
import { errors } from '../error';
import {
  badAnswer,
  GraphqlError,
  githubFailure,
  graphqlFailure,
  notSent,
  quotaHeld,
  unanswered,
  type Call,
} from './mapping';

/** GitHub's REST API host; every call goes here and nowhere else. */
export const githubApi = 'https://api.github.com';

/** The REST API version every call pins. */
export const apiVersion = '2022-11-28';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; a bigger one is a bad answer. */
export const maximumBytes = 8_388_608;

/** Where a call's token comes from: a fixed token, or a GitHub App installation token that is fetched and renewed as needed. */
export interface GithubCredential {
  /** The token to send now. */
  readonly current: () => Promise<Result<Secret, ProviderError>>;
  /** A new token after GitHub refused `refused` with a 401; absent for a fixed token, which cannot be renewed. */
  readonly renew?: (refused: Secret) => Promise<Result<Secret, ProviderError>>;
  /** The login of the App's bot account, which `/user` does not answer for an installation token; absent for a token, whose account `/user` names. */
  readonly login?: () => Promise<Result<string, ProviderError>>;
  /** What the App's installation was granted on each permission, such as `actions: 'read'`, as its token answer lists; absent for a token, whose grants GitHub does not list. */
  readonly grants?: () => Promise<Result<Readonly<Record<string, string>>, ProviderError>>;
  /** Counts each answered call against the quota of the installation or token, absent when nothing counts. */
  readonly meter?: QuotaMeter;
  /** Says until when the quota refuses a call, background or not, absent when nothing is refused. */
  readonly held?: QuotaGate;
  /** The last answer with an ETag to each GET this credential sent without one of its own, by path, so the next read of an unchanged answer costs a 304 that GitHub does not charge; absent when nothing is kept. */
  readonly answers?: KeptAnswers;
}

/** The answers one credential keeps for conditional reads, least recently used first, with the bytes of their bodies in all. */
export interface KeptAnswers {
  readonly entries: Map<string, KeptAnswer>;
  bytes: number;
}

/** One kept answer and the bytes of its body. */
interface KeptAnswer {
  readonly answer: RestAnswer;
  readonly bytes: number;
}

/** The most bytes of bodies one credential keeps for conditional reads; the least recently used go first. */
export const keptBytes = 2_097_152;

/** The largest body kept for a conditional read; a larger one is read in full each time. */
export const keptEntryBytes = 262_144;

/**
 * Makes an empty store of answers kept for conditional reads.
 * @returns The store.
 */
export function keptAnswers(): KeptAnswers {
  return { entries: new Map(), bytes: 0 };
}

/** One REST call: the method, the path with its query, an optional JSON body and the ETag of a cached answer. */
export interface RestRequest {
  readonly fetch: Fetcher;
  readonly token: GithubCredential;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  readonly etag?: string | null | undefined;
  readonly operation: string;
  readonly target: string | undefined;
  /** True when sending the call twice does no harm, such as asking for an installation token, so a lost answer may be retried like a read. */
  readonly repeatable?: boolean;
  /** True for an endpoint that answers with where to download, such as a job's log: a redirect's address comes back as the answer's body, never followed, in place of a failure. */
  readonly redirect?: boolean;
}

/** A successful answer: its status, its JSON body (none for a 304 or 204), its ETag and its Link header. */
export interface RestAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly etag: string | null;
  readonly link: string | null;
}

/** One GraphQL call: the fetcher, the token, the document, its variables, the operation and its target. */
export interface GraphqlRequest extends Pick<
  RestRequest,
  'fetch' | 'token' | 'operation' | 'target'
> {
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

const Envelope = z.object({
  data: z.unknown().optional(),
  errors: z.array(GraphqlError).max(100).optional(),
});

/** A GitHub issue named by an upstream id `owner/name#number`. */
export interface IssueAddress {
  readonly repo: string;
  readonly number: number;
  readonly path: string;
}

const issueTarget = /^([A-Za-z0-9-]{1,39}\/(?!\.\.?#)[A-Za-z0-9._-]{1,100})#([1-9][0-9]{0,9})$/;

/** A Dependabot alert's upstream id, as the alerts feeder writes it: owner/name/dependabot/number. */
const alertTarget = /^([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})\/dependabot\/[1-9][0-9]{0,9}$/;

/**
 * Reads the repository an issue, a pull request or an alert lives in from its upstream id.
 * @param item The upstream id, such as owner/name#12 or owner/name/dependabot/3.
 * @returns The repository as owner/name, or undefined when the id names none.
 */
export function repositoryOf(item: string): RepositoryName | undefined {
  const [owner, name] =
    (issueTarget.exec(item)?.[1] ?? alertTarget.exec(item)?.[1])?.split('/') ?? [];
  return owner === undefined || name === undefined ? undefined : `${owner}/${name}`;
}

/**
 * Reads a response body as text, stopping once it passes the size cap.
 * @param response The response.
 * @returns The text, or why it could not be read: lost when the read itself broke off, as on a timeout.
 */
async function boundedText(
  response: Response,
): Promise<Result<string, { readonly lost: boolean; readonly cause: unknown }>> {
  const body = response.body;
  if (body === null) return ok('');
  const chunks: Uint8Array[] = [];
  const read = await fromPromise(
    async () => {
      const reader = body.getReader();
      let size = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const chunk: unknown = next.value;
        size += chunk instanceof Uint8Array ? chunk.byteLength : Infinity;
        if (!(chunk instanceof Uint8Array) || size > maximumBytes) {
          await reader.cancel();
          return false;
        }
        chunks.push(chunk);
      }
      return true;
    },
    (thrown) => ({ lost: true, cause: thrown }),
  );
  if (!read.ok) return read;
  if (!read.value) return err({ lost: false, cause: `the body is over ${maximumBytes} bytes` });
  return ok(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Builds the request headers: the token, the pinned version, the user agent and the cached ETag.
 * @param request The call.
 * @param token The token to send.
 * @returns The headers.
 */
function headersOf(request: RestRequest, token: Secret): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token.reveal()}`,
    'x-github-api-version': apiVersion,
    'user-agent': 'edgar',
    ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(request.etag === undefined || request.etag === null
      ? {}
      : { 'if-none-match': request.etag }),
  };
}

/**
 * Sends a REST call to GitHub with a timeout; a redirect comes back as a failure, or as its address for a call that asks for it, never followed. A GET that names no ETag of its own is sent as a conditional read when the credential kept an answer for it, and an unchanged answer comes back as the kept one. When GitHub refuses a token that can be renewed with a 401, the call is sent once more with a new token, which is safe since GitHub did nothing with it. While the quota is held, as its gate says for a call whose signal marks it background or not, nothing is sent and the call is rate limited until the reset.
 * @param request The call.
 * @param signal Cancels the call, and marks it background work when `inBackground` made it.
 * @returns The answer, with a 304 as an answer with no body, or the classified failure.
 */
export async function rest(
  request: RestRequest,
  signal: AbortSignal,
): Promise<Result<RestAnswer, ProviderError>> {
  const until = request.token.held?.(resourceOf(request.path), isBackground(signal));
  if (until !== undefined) {
    const read = request.repeatable ?? request.method === 'GET';
    return err(quotaHeld({ operation: request.operation, target: request.target, read }, until));
  }
  const kept = keptAnswerOf(request);
  const sent = kept === undefined ? request : { ...request, etag: kept.answer.etag };
  const token = await request.token.current();
  if (!token.ok) return token;
  const first = await sendOnce(sent, token.value, signal);
  const renew = request.token.renew;
  if (first.ok || first.error.code !== 'error_github_unauthenticated' || renew === undefined)
    return remembered(request, kept, first);
  const renewed = await renew(token.value);
  if (!renewed.ok) return renewed;
  return remembered(request, kept, await sendOnce(sent, renewed.value, signal));
}

/**
 * Finds the answer kept for a GET that names no ETag of its own, so it can be sent as a conditional read.
 * @param request The call.
 * @returns The kept answer, or undefined when the call is no such GET or nothing is kept for it.
 */
function keptAnswerOf(request: RestRequest): KeptAnswer | undefined {
  if (request.method !== 'GET' || request.etag !== undefined) return undefined;
  return request.token.answers?.entries.get(request.path);
}

/**
 * Drops the answer kept for a path, if any.
 * @param store The kept answers.
 * @param path The path.
 * @returns Nothing.
 */
function forget(store: KeptAnswers, path: string): void {
  const known = store.entries.get(path);
  if (known === undefined) return;
  store.entries.delete(path);
  store.bytes -= known.bytes;
}

/**
 * Keeps an answer for a path as the most recently used, then drops the least recently used answers until the bodies fit the byte bound.
 * @param store The kept answers.
 * @param path The path.
 * @param entry The answer and its body's bytes.
 * @returns Nothing.
 */
function keep(store: KeptAnswers, path: string, entry: KeptAnswer): void {
  forget(store, path);
  store.entries.set(path, entry);
  store.bytes += entry.bytes;
  for (const oldest of store.entries.keys()) {
    if (store.bytes <= keptBytes) return;
    forget(store, oldest);
  }
}

/**
 * Turns a 304 to a conditional read into the answer kept for it, used again, and keeps a new answer with an ETag and a body of at most `keptEntryBytes` to a GET that named none.
 * @param request The call.
 * @param kept The answer kept for it, if the read was conditional.
 * @param sent What GitHub answered, with its body's bytes.
 * @returns The kept answer for a 304 to a conditional read, otherwise GitHub's answer.
 */
function remembered(
  request: RestRequest,
  kept: KeptAnswer | undefined,
  sent: Result<SentAnswer, ProviderError>,
): Result<RestAnswer, ProviderError> {
  if (!sent.ok) return sent;
  const { answer, bytes } = sent.value;
  const store = request.token.answers;
  if (store === undefined || request.method !== 'GET' || request.etag !== undefined)
    return ok(answer);
  if (kept !== undefined && answer.status === 304) {
    keep(store, request.path, kept);
    return ok(kept.answer);
  }
  forget(store, request.path);
  if (answer.status === 200 && answer.etag !== null && bytes <= keptEntryBytes)
    keep(store, request.path, { answer, bytes });
  return ok(answer);
}

/** What one send got: the answer, and the bytes of its body. */
interface SentAnswer {
  readonly answer: RestAnswer;
  readonly bytes: number;
}

/**
 * Sends one REST call to GitHub, once, with a timeout, counting the answer against the credential's quota unless GitHub answered 304, which it does not charge.
 * @param request The call.
 * @param token The token to send.
 * @param signal Cancels the call.
 * @returns The answer, or the classified failure.
 */
async function sendOnce(
  request: RestRequest,
  token: Secret,
  signal: AbortSignal,
): Promise<Result<SentAnswer, ProviderError>> {
  const call: Call = {
    operation: request.operation,
    target: request.target,
    read: request.repeatable ?? request.method === 'GET',
  };
  const init: RequestInit = {
    method: request.method,
    redirect: 'manual',
    headers: headersOf(request, token),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  };
  const sent = await fromPromise(
    () => request.fetch(`${githubApi}${request.path}`, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(call, sent.error));
  const { status, headers } = sent.value;
  if (status !== 304) request.token.meter?.(request.operation, headers);
  const etag = headers.get('etag');
  const link = headers.get('link');
  if (status === 304) return ok({ answer: { status, body: undefined, etag, link }, bytes: 0 });
  if (request.redirect === true && status >= 300 && status < 400)
    return ok({ answer: { status, body: headers.get('location'), etag, link }, bytes: 0 });
  const text = await boundedText(sent.value);
  if (!text.ok) {
    const { lost, cause } = text.error;
    return err(lost ? unanswered(call, cause) : badAnswer(call, { status, reason: cause }));
  }
  const json = fromThrowing(
    (): unknown => (text.value === '' ? undefined : JSON.parse(text.value)),
    () => undefined,
  );
  if (status >= 200 && status < 300) {
    const bytes = Buffer.byteLength(text.value);
    return json.ok
      ? ok({ answer: { status, body: json.value, etag, link }, bytes })
      : err(badAnswer(call, { status }));
  }
  return err(githubFailure(call, { status, headers, body: json.ok ? json.value : undefined }));
}

/**
 * Sends a REST call to GitHub and parses the answer's body.
 * @param request The call.
 * @param schema The answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed body, or the classified failure; a body of the wrong shape is a bad answer.
 */
export async function parsedRest<T>(
  request: RestRequest,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const answer = await rest(request, signal);
  if (!answer.ok) return answer;
  const parsed = schema.safeParse(answer.value.body);
  if (parsed.success) return ok(parsed.data);
  const call: Call = {
    operation: request.operation,
    target: request.target,
    read: request.method === 'GET',
  };
  return err(badAnswer(call, parsed.error.issues));
}

/**
 * Sends one GraphQL document to GitHub through the REST call, so it shares its timeout, size cap and refusal of redirects.
 * @param request The document, its variables and the call's facts.
 * @param signal Cancels the call.
 * @returns The answer's `data`, or the classified failure; a 200 that lists errors is a failure.
 */
export async function graphql(
  request: GraphqlRequest,
  signal: AbortSignal,
): Promise<Result<unknown, ProviderError>> {
  const { query, variables, ...facts } = request;
  const body = { query, variables };
  const answer = await rest({ ...facts, method: 'POST', path: '/graphql', body }, signal);
  if (!answer.ok) return answer;
  const call: Call = { operation: request.operation, target: request.target, read: false };
  const envelope = Envelope.safeParse(answer.value.body);
  if (!envelope.success) return err(badAnswer(call, envelope.error.issues));
  const listed = envelope.data.errors ?? [];
  if (listed.length > 0) return err(graphqlFailure(call, listed));
  const data = envelope.data.data;
  return data === undefined || data === null ? err(badAnswer(call, { data })) : ok(data);
}

/**
 * Parses an upstream id `owner/name#number` into the issue's API path.
 * @param target The upstream id.
 * @param operation The operation that needs it.
 * @returns The address, or `error_github_target_invalid`.
 */
export function issueAddress(
  target: string,
  operation: string,
): Result<IssueAddress, ProviderError> {
  const match = issueTarget.exec(target);
  const repo = match?.[1];
  const number = Number(match?.[2]);
  if (repo !== undefined && Number.isSafeInteger(number)) {
    return ok({ repo, number, path: `/repos/${repo}/issues/${number}` });
  }
  const found = problem(errors, 'error_github_target_invalid', { target });
  return err(notSent(found, { operation, target, read: false }));
}
