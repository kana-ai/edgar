import { err, microUsd, ok, problem, type MicroUsd, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import type { Usage } from '../port/types';
import type { Price } from './prices';

/** One usage row's cost, as the budget reads it. */
export interface SpendLine {
  readonly sessionId: string;
  readonly costMicroUsd: number;
}

/** How deep delegation may nest; deeper chains are not followed. */
export const delegationDepth = 32;

/**
 * Prices one request in whole micro-dollars, rounded up, every token field counted.
 * @param requestKey The proxy's key for the request, for the message.
 * @param usage The request's tokens.
 * @param price The price in force when it was made.
 * @returns The cost, or `error_cost_overflow` when it does not fit a safe integer.
 */
export function costOf(requestKey: string, usage: Usage, price: Price): Result<MicroUsd, Problem> {
  const total =
    usage.inputTokens * price.inputMicroUsdPerMtok +
    usage.cacheReadTokens * price.cacheReadMicroUsdPerMtok +
    usage.cacheWriteTokens * price.cacheWriteMicroUsdPerMtok +
    usage.outputTokens * price.outputMicroUsdPerMtok;
  const cost = microUsd.safeParse(Math.ceil(total / 1_000_000));
  if (!Number.isSafeInteger(total) || !cost.success)
    return err(problem(errors, 'error_cost_overflow', { request: requestKey }));
  return ok(cost.data);
}

/**
 * Sums a session's own spend: its true cost, never its children's.
 * @param lines Every usage line in view.
 * @param sessionId The session.
 * @returns The sum in micro-dollars.
 */
export function ownSpend(lines: readonly SpendLine[], sessionId: string): number {
  return lines
    .filter((line) => line.sessionId === sessionId)
    .reduce((sum, line) => sum + line.costMicroUsd, 0);
}

/**
 * Tells whether a session delegated, directly or through children, to another.
 * @param parents Each session's delegating session.
 * @param ancestor The possible ancestor.
 * @param session The session.
 * @returns Whether the ancestor is on the session's delegation chain, itself included.
 */
function descends(
  parents: ReadonlyMap<string, string | null>,
  ancestor: string,
  session: string,
): boolean {
  let current: string | null | undefined = session;
  for (
    let depth = 0;
    depth <= delegationDepth && current !== null && current !== undefined;
    depth += 1
  ) {
    if (current === ancestor) return true;
    current = parents.get(current);
  }
  return false;
}

/**
 * Sums what counts against a session's budget: its own spend and that of every session it delegated to.
 * @param lines Every usage line of the run.
 * @param parents Each session's delegating session.
 * @param sessionId The session.
 * @returns The sum in micro-dollars.
 */
export function budgetSpend(
  lines: readonly SpendLine[],
  parents: ReadonlyMap<string, string | null>,
  sessionId: string,
): number {
  return lines
    .filter((line) => descends(parents, sessionId, line.sessionId))
    .reduce((sum, line) => sum + line.costMicroUsd, 0);
}
