import {
  err,
  problem,
  type Authentication,
  type ErrorKind,
  type Problem,
  type Result,
  type VerifiedIdentity,
} from '@edgar/core';
import { errors } from '../error';
import { openScope, type Scope } from '../scope/authorize';
import { readOnlyRoles } from '../scope/grants';
import type { ResolvedMember } from './member';

/** What the access check of a request needs: the mounted authentications, member resolution with the roles the member holds now, and where refusals are logged. */
export interface AccessDependencies {
  readonly authentications: readonly Authentication[];
  readonly members: (identity: VerifiedIdentity) => Promise<Result<ResolvedMember, Problem>>;
  readonly refused: (refusal: Problem) => void;
}

type Shown = 'unauthenticated' | 'refused' | 'unavailable' | 'detailed';

const shownAs = {
  invalid: 'unauthenticated',
  rejected: 'refused',
  unauthenticated: 'unauthenticated',
  denied: 'detailed',
  not_found: 'unauthenticated',
  conflict: 'refused',
  rate_limited: 'unavailable',
  unavailable: 'unavailable',
  internal: 'unavailable',
} as const satisfies Record<ErrorKind, Shown>;

const generic = {
  unauthenticated: { status: 401, problem: problem(errors, 'error_access_unauthenticated') },
  refused: { status: 403, problem: problem(errors, 'error_access_refused') },
  unavailable: { status: 503, problem: problem(errors, 'error_access_unavailable') },
} as const;

/**
 * Proves who sent a request with each mounted authentication in turn.
 * @param authentications The mounted authentications, in configuration order.
 * @param headers The request headers.
 * @returns The first identity proved, else the first refusal that is an outage, so a store that is down answers 503 rather than hiding behind an earlier sign-in's 401, else the first refusal.
 */
async function identify(
  authentications: readonly Authentication[],
  headers: Headers,
): Promise<Result<VerifiedIdentity, Problem>> {
  const refusals: Problem[] = [];
  for (const authentication of authentications) {
    const result = await authentication(headers);
    if (result.ok) return result;
    refusals.push(result.error);
  }
  const outage = refusals.find(
    (refusal) => refusal.kind === 'unavailable' || refusal.kind === 'internal',
  );
  return err(outage ?? refusals[0] ?? problem(errors, 'error_access_unconfigured'));
}

/**
 * Resolves the scope of a request: who sent it, their member row and the roles they hold now, capped at Viewer when the proof only reads; someone with no role is refused before any row is written.
 * @param dependencies What the check needs.
 * @param request The request.
 * @returns The scope, or why the request is refused.
 */
export async function resolveScope(
  dependencies: AccessDependencies,
  request: Request,
): Promise<Result<Scope, Problem>> {
  const identity = await identify(dependencies.authentications, request.headers);
  if (!identity.ok) return identity;
  if (identity.value.email.endsWith('.invalid')) {
    return err(problem(errors, 'error_access_reserved_email', { email: identity.value.email }));
  }
  const member = await dependencies.members(identity.value);
  if (!member.ok) return member;
  const { roles } = member.value;
  return openScope(
    member.value.id,
    identity.value.email,
    identity.value.readOnly === true ? readOnlyRoles(roles) : roles,
    identity.value.viaToken === true,
  );
}

/**
 * Answers a refused request; only a denial says why, every other refusal gets a generic body and its details go to the log.
 * @param refusal Why the request is refused.
 * @returns The response, never cached.
 */
function refusalResponse(refusal: Problem): Response {
  const shown = shownAs[refusal.kind];
  const answer = shown === 'detailed' ? { status: 403, problem: refusal } : generic[shown];
  const { code, message, fix } = answer.problem;
  return Response.json(
    { code, message, fix },
    { status: answer.status, headers: { 'cache-control': 'no-store' } },
  );
}

/**
 * Wraps a request handler so it runs only for a member with a role, and logs every refusal.
 * @param dependencies What the check needs.
 * @param handle The handler, given the member's scope.
 * @returns A handler edgard can mount; every response it returns is marked no-store.
 */
export function withAccess(
  dependencies: AccessDependencies,
  handle: (request: Request, scope: Scope) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const scope = await resolveScope(dependencies, request);
    if (!scope.ok) {
      dependencies.refused(scope.error);
      return refusalResponse(scope.error);
    }
    const response = await handle(request, scope.value);
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'no-store');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
