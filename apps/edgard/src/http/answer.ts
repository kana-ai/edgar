import { refusalStatus, type Outcome, type RefusalCode } from '@edgar/contracts';
import type { ErrorKind, Problem } from '@edgar/core';

/** An answer before it travels: the status and the outcome body. */
export interface Answer {
  readonly status: number;
  readonly body: Outcome<unknown>;
}

/**
 * Turns an answer into an HTTP response that is never cached.
 * @param answer The answer.
 * @returns The response.
 */
export function respond(answer: Answer): Response {
  return Response.json(answer.body, {
    status: answer.status,
    headers: { 'cache-control': 'no-store' },
  });
}

const refusalOf = {
  invalid: 'invalid_input',
  rejected: 'config_invalid',
  unauthenticated: 'not_authenticated',
  denied: 'not_permitted',
  not_found: 'not_found',
  conflict: 'conflict',
  rate_limited: 'rate_limited',
  unavailable: 'unavailable',
  internal: 'unavailable',
} as const satisfies Record<ErrorKind, RefusalCode>;

/**
 * Answers an accepted request.
 * @param value The value the route's output schema passed.
 * @returns A 200 answer with the outcome.
 */
export function acceptedAnswer(value: unknown): Answer {
  return { status: 200, body: { ok: true, value } };
}

/**
 * Answers a refused request with the status its code fixes.
 * @param code The refusal code.
 * @param message A fixed message, safe to show.
 * @param fix The one thing to do, when there is one.
 * @returns The answer.
 */
export function refusedAnswer(code: RefusalCode, message: string, fix?: string): Answer {
  const error = fix === undefined ? { code, message } : { code, message, fix };
  return { status: refusalStatus[code], body: { ok: false, error } };
}

/**
 * Answers an internal failure: a 500 that names only an error id the log holds.
 * @param errorId The id the log line carries.
 * @returns The answer.
 */
export function internalAnswer(errorId: string): Answer {
  const error = { code: 'unavailable', message: 'Edgar hit an internal error.', errorId } as const;
  return { status: 500, body: { ok: false, error } };
}

/**
 * Answers a problem a handler returned; a code ending in `_stale` is a stale version, an internal problem shows only its error id.
 * @param failure The problem.
 * @param errorId The id to log it under when it is internal.
 * @returns The answer.
 */
export function problemAnswer(failure: Problem, errorId: string): Answer {
  if (failure.kind === 'internal') return internalAnswer(errorId);
  const code = failure.code.endsWith('_stale') ? 'stale' : refusalOf[failure.kind];
  return refusedAnswer(code, failure.message, failure.fix);
}

const signInShown = {
  invalid: 'not_authenticated',
  rejected: 'not_authenticated',
  unauthenticated: 'not_authenticated',
  denied: 'not_permitted',
  not_found: 'not_authenticated',
  conflict: 'not_permitted',
  rate_limited: 'unavailable',
  unavailable: 'unavailable',
  internal: 'unavailable',
} as const satisfies Record<ErrorKind, 'not_authenticated' | 'not_permitted' | 'unavailable'>;

/**
 * Answers a request whose sign-in failed; only a denial says why, the rest get a generic body as in `@edgar/access`.
 * @param failure Why the scope was refused.
 * @returns The answer.
 */
export function signInAnswer(failure: Problem): Answer {
  const shown = signInShown[failure.kind];
  if (shown === 'not_permitted' && failure.kind === 'denied') {
    return refusedAnswer('not_permitted', failure.message, failure.fix);
  }
  if (shown === 'not_permitted')
    return refusedAnswer('not_permitted', 'This workspace refuses the request.');
  if (shown === 'unavailable') {
    return refusedAnswer(
      'unavailable',
      'Access cannot be checked right now.',
      'Try again in a moment.',
    );
  }
  return refusedAnswer(
    'not_authenticated',
    'This request does not prove who sent it.',
    'Sign in through the workspace address, or run edgar login.',
  );
}
