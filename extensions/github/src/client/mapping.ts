import {
  badAnswerError,
  notSentError,
  problem,
  providerError,
  retryAtOf,
  unansweredError,
  type MappingRow,
  type Problem,
  type ProviderError,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** What a call is about: its operation, its target and whether it only reads. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
  readonly read: boolean;
}

/** A failed answer: its status, its headers and its JSON body, when it had one. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

/** The operation that lists a repository's Dependabot alerts; a refusal of it has its own row. */
export const alertsOperation = 'dependabot.alerts';

/** The operation that reads one Dependabot alert and dismisses it on a person's word. */
export const dismissOperation = 'dependabot.dismiss';

/** The operation that posts a review with notes on a pull request; a refusal of a note outside the diff has its own row. */
export const reviewOperation = 'pulls.reviews.create';

/** The operation that trades the GitHub App's signed request for an installation token; its refusals have their own rows. */
export const appTokenOperation = 'app.installation_token';

/** The operation that reads the GitHub App itself with its signed request; a 401 on it is a refused App too. */
export const appOperation = 'app.get';

type MappedCode =
  | 'error_github_unauthenticated'
  | 'error_github_app_refused'
  | 'error_github_installation_missing'
  | 'error_github_installation_suspended'
  | 'error_github_denied'
  | 'error_github_alerts_denied'
  | 'error_github_rate_limited'
  | 'error_github_not_found'
  | 'error_github_invalid'
  | 'error_github_note_outside_diff'
  | 'error_github_unavailable'
  | 'error_github_redirected'
  | 'error_github_conflict';

const rows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': { code: 'error_github_redirected', retry: 'permanent', progress: 'refused' },
    '401': { code: 'error_github_unauthenticated', retry: 'permanent', progress: 'refused' },
    '401:app': { code: 'error_github_app_refused', retry: 'permanent', progress: 'refused' },
    '403:app': {
      code: 'error_github_installation_suspended',
      retry: 'permanent',
      progress: 'refused',
    },
    '404:app': {
      code: 'error_github_installation_missing',
      retry: 'permanent',
      progress: 'refused',
    },
    '403': { code: 'error_github_denied', retry: 'permanent', progress: 'refused' },
    '403:alerts': { code: 'error_github_alerts_denied', retry: 'permanent', progress: 'refused' },
    '403:rate_limited': {
      code: 'error_github_rate_limited',
      retry: 'temporary',
      progress: 'refused',
    },
    '403:secondary_rate_limited': {
      code: 'error_github_rate_limited',
      retry: 'temporary',
      progress: 'refused',
    },
    '404': { code: 'error_github_not_found', retry: 'permanent', progress: 'refused' },
    '404:write': { code: 'error_github_not_found', retry: 'temporary', progress: 'refused' },
    '422': { code: 'error_github_invalid', retry: 'permanent', progress: 'refused' },
    '422:outside_diff': {
      code: 'error_github_note_outside_diff',
      retry: 'permanent',
      progress: 'refused',
    },
    '422:conflict': { code: 'error_github_conflict', retry: 'permanent', progress: 'refused' },
    'graphql:STALE_DATA': {
      code: 'error_github_conflict',
      retry: 'permanent',
      progress: 'refused',
    },
    'graphql:NOT_FOUND': {
      code: 'error_github_not_found',
      retry: 'permanent',
      progress: 'refused',
    },
    'graphql:FORBIDDEN': { code: 'error_github_denied', retry: 'permanent', progress: 'refused' },
    'graphql:UNPROCESSABLE': {
      code: 'error_github_invalid',
      retry: 'permanent',
      progress: 'refused',
    },
    'graphql:RATE_LIMITED': {
      code: 'error_github_rate_limited',
      retry: 'temporary',
      progress: 'refused',
    },
    '429': { code: 'error_github_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_github_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const VendorError = z.object({
  message: z.string().max(4000).optional(),
  errors: z
    .array(
      z.union([
        z.object({
          code: z.string().max(100).optional(),
          message: z.string().max(4000).optional(),
        }),
        z
          .string()
          .max(4000)
          .transform((message) => ({ code: undefined, message })),
      ]),
    )
    .max(100)
    .optional(),
});

/** One error a GraphQL answer lists: GitHub's error type, when it gives one, and its message. */
export const GraphqlError = z.object({
  type: z.string().max(100).optional(),
  message: z.string().max(4000).optional(),
});

/** What GitHub says when a write lost a race; GitHub gives these no code of their own, so this table matches its words, checked against captured answers. */
const conflictMessages = [
  'reference already exists',
  'a pull request already exists',
  'update is not a fast forward',
  'expected branch to point to',
  'rejecting non-fast forward update',
] as const;

/** What GitHub says when a review note names a line or path outside the pull request's diff, as a bare string in its errors; it gives these no code, so this table matches its words. */
const outsideDiffMessages: readonly string[] = ['could not be resolved'];

/**
 * Tells whether any of GitHub's messages says a review note is outside the diff.
 * @param messages The messages, some missing.
 * @returns True when one does.
 */
function outsideDiff(messages: readonly (string | undefined)[]): boolean {
  return messages.some((message) => {
    const lower = message?.toLowerCase() ?? '';
    return outsideDiffMessages.some((words) => lower.includes(words));
  });
}

/** The operation that moves a branch through GraphQL's updateRefs from an expected head; GitHub answers an expected head the branch no longer points at with its generic error and no type, as captured, so that answer to this operation is a conflict. */
export const refsUpdateOperation = 'git.refs.update';

/**
 * Tells whether any of GitHub's messages names a lost race.
 * @param messages The messages, some missing.
 * @returns True when one names a conflict.
 */
function conflicted(messages: readonly (string | undefined)[]): boolean {
  return messages.some((message) => {
    const lower = message?.toLowerCase() ?? '';
    return conflictMessages.some((words) => lower.includes(words));
  });
}

/** How long to wait after a secondary rate limit that names no time, as GitHub's guidance asks. */
const secondaryWaitSeconds = 60;

/**
 * Picks the row key of an answer: any 3xx is a redirect, a 401 or 404 on a call signed as the App is a refused App or a missing installation, a 404 on a write is temporary, since a card or pull request Edgar just saw or made can be missing for a moment while GitHub catches up (a token without the scope also gets a 404, so the bounded retries end it), a 422 on a review whose note is outside the diff is its own refusal, a 422 that names a lost race is a conflict, a 403 is the rate limit when its headers say so, the secondary rate limit when only its message does, since GitHub gives that one no code, a suspended installation on a call signed as the App, a refused Dependabot alerts list when alerts are off or the token may not read them, and otherwise a refusal.
 * @param call The call, for whether it writes.
 * @param answer The status and headers.
 * @param messages GitHub's message first, then the messages of the errors it lists.
 * @returns The key into the mapping table.
 */
function keyOf(call: Call, answer: Answer, messages: readonly (string | undefined)[]): string {
  const app = call.operation === appTokenOperation || call.operation === appOperation;
  if (answer.status >= 300 && answer.status < 400) return '3xx';
  if (app && (answer.status === 401 || answer.status === 404)) return `${answer.status}:app`;
  if (answer.status === 404 && !call.read) return '404:write';
  if (answer.status === 422 && call.operation === reviewOperation && outsideDiff(messages))
    return '422:outside_diff';
  if (answer.status === 422 && conflicted(messages)) return '422:conflict';
  if (answer.status !== 403) return String(answer.status);
  const headers = answer.headers;
  if (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after'))
    return '403:rate_limited';
  if (messages[0]?.toLowerCase().includes('secondary rate limit') === true)
    return '403:secondary_rate_limited';
  if (app) return '403:app';
  return call.operation === alertsOperation ? '403:alerts' : '403';
}

/**
 * Reads when a rate limit resets from GitHub's headers: Retry-After, then the wait given, then the reset time.
 * @param headers The answer's headers.
 * @param wait The seconds to wait when GitHub sends no Retry-After, or NaN for none.
 * @returns The reset time, or undefined when GitHub gave none.
 */
function resetOf(headers: Headers, wait: number): Date | undefined {
  const now = Date.now();
  const after = retryAtOf(headers, now);
  if (after !== undefined) return after;
  if (Number.isFinite(wait)) return new Date(now + wait * 1000);
  const at = Number(headers.get('x-ratelimit-reset') ?? Number.NaN);
  return Number.isFinite(at) && at > 0 ? new Date(at * 1000) : undefined;
}

/**
 * Classifies a failed GitHub answer by its status; anything unclassified is unexpected and permanent.
 * @param call The call that failed.
 * @param answer The status, headers and body.
 * @returns The provider error; a temporary row stays temporary for a write only when GitHub refused it.
 */
export function githubFailure(call: Call, answer: Answer): ProviderError {
  const parsed = VendorError.safeParse(answer.body);
  const listed = parsed.success ? (parsed.data.errors ?? []) : [];
  const vendorCode =
    listed.find((error) => error.code !== undefined)?.code ?? String(answer.status);
  const cause = { status: answer.status, body: parsed.success ? parsed.data : undefined };
  const messages = [
    parsed.success ? parsed.data.message : undefined,
    ...listed.map((error) => error.message),
  ];
  const key = keyOf(call, answer, messages);
  return classified(call, key, {
    status: answer.status,
    headers: answer.headers,
    vendorCode,
    cause,
    said: saidOf(String(answer.status), messages),
  });
}

/**
 * Classifies the errors a GraphQL answer listed by GitHub's error type; a moved branch is a conflict, matched on its message since GitHub's type for it is not documented, and so is an untyped answer to a branch move from an expected head.
 * @param call The call that failed.
 * @param listed The errors the answer listed.
 * @returns The provider error; an unknown type is unexpected and permanent.
 */
export function graphqlFailure(
  call: Call,
  listed: readonly z.output<typeof GraphqlError>[],
): ProviderError {
  const vendorCode = listed.find((error) => error.type !== undefined)?.type ?? 'graphql';
  const stale = call.operation === refsUpdateOperation && vendorCode === 'graphql';
  const moved = stale || conflicted(listed.map((error) => error.message));
  const key = moved ? 'graphql:STALE_DATA' : `graphql:${vendorCode}`;
  const cause = { status: 200, errors: listed.slice(0, 5) };
  const said = saidOf(
    vendorCode,
    listed.map((error) => error.message),
  );
  return classified(call, key, { status: 200, headers: new Headers(), vendorCode, cause, said });
}

/** Token shapes GitHub could echo back, never kept in a message. */
const tokenShape = /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g;

/**
 * What GitHub said, for a person reading the failure: its status or error type and its first message, on one line, with anything shaped like a token removed and cut short.
 * @param status The HTTP status, or the GraphQL error type.
 * @param messages GitHub's messages, some missing.
 * @returns The words, such as "404 Not Found".
 */
function saidOf(status: string, messages: readonly (string | undefined)[]): string {
  const first = messages.find((message) => message !== undefined && message.trim() !== '') ?? '';
  const line = first.replace(tokenShape, '[redacted]').replace(/\s+/g, ' ').trim();
  const short = line.length > 160 ? `${line.slice(0, 159)}…` : line;
  return short === '' ? status : `${status} ${short}`;
}

/**
 * Ends a problem's message with what GitHub said, so the failure a run or an owed write records keeps it.
 * @param found The problem.
 * @param said What GitHub said.
 * @returns The problem with the words added.
 */
function withSaid(found: Problem, said: string): Problem {
  return { ...found, message: `${found.message} GitHub said: ${said}.` };
}

/**
 * Turns a row key into a provider error; a key with no row is unexpected and permanent.
 * @param call The call that failed.
 * @param key The key into the mapping table.
 * @param facts The status, the headers, the vendor code, the original and what GitHub said.
 * @returns The provider error; a temporary row stays temporary for a write only when GitHub refused it.
 */
function classified(
  call: Call,
  key: string,
  facts: {
    readonly status: number;
    readonly headers: Headers;
    readonly vendorCode: string;
    readonly cause: unknown;
    readonly said: string;
  },
): ProviderError {
  const { vendorCode, cause } = facts;
  const row = rows.get(key);
  if (row === undefined) {
    const found = problem(errors, 'error_github_unexpected', {
      operation: call.operation,
      status: facts.status,
    });
    const progress = 'bad_answer';
    return providerError('github', withSaid(found, facts.said), call, {
      retry: 'permanent',
      progress,
      vendorCode,
      cause,
    });
  }
  const unsafe = row.retry === 'temporary' && !call.read && row.progress !== 'refused';
  const retryAt = resetOf(
    facts.headers,
    key === '403:secondary_rate_limited' ? secondaryWaitSeconds : Number.NaN,
  );
  const found = problem(errors, row.code, {
    operation: call.operation,
    reset: retryAt?.toISOString() ?? 'an unknown time',
  });
  return providerError('github', withSaid(found, facts.said), call, {
    retry: unsafe ? 'permanent' : row.retry,
    progress: row.progress,
    vendorCode,
    cause,
    retryAt,
  });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable, temporary only for a read.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  const operation = call.operation;
  return unansweredError('github', call, cause, {
    refused: problem(errors, 'error_github_fetch_refused', { operation }),
    unavailable: problem(errors, 'error_github_unavailable', { operation }),
    retry: call.read ? 'temporary' : 'permanent',
  });
}

/**
 * Builds the failure of an answer whose body cannot be read or has the wrong shape.
 * @param call The call.
 * @param cause Why the body was refused.
 * @returns A permanent bad answer.
 */
export function badAnswer(call: Call, cause: unknown): ProviderError {
  const found = problem(errors, 'error_github_bad_answer', { operation: call.operation });
  return badAnswerError('github', found, call, cause);
}

/**
 * Builds the failure of a call Edgar refused to send or could not finish.
 * @param found The problem that stopped it.
 * @param call The call.
 * @param cause The detail, if any.
 * @returns A permanent, unsent failure.
 */
export function notSent(found: Problem, call: Call, cause?: unknown): ProviderError {
  return notSentError('github', found, call, cause);
}

/**
 * Builds the failure of a call Edgar kept back because the quota it counts against is held: empty, or down to the reserve kept for runs' steps for a background call.
 * @param call The call.
 * @param reset When the quota resets.
 * @returns A temporary rate limit, never sent, that may be sent again at the reset.
 */
export function quotaHeld(call: Call, reset: Date): ProviderError {
  const found = problem(errors, 'error_github_rate_limited', {
    operation: call.operation,
    reset: reset.toISOString(),
  });
  return providerError('github', found, call, {
    retry: 'temporary',
    progress: 'not_sent',
    vendorCode: undefined,
    cause: 'the quota is held until its reset',
    retryAt: reset,
  });
}
