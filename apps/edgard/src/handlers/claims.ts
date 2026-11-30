import type { OutputOf } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { holdClaims, holdState, releaseClaims } from '@edgar/engine';
import type { Handler } from '../http/pipeline';
import { memberOf } from './pause';

/** What the claim hold handlers need: the database. */
export interface ClaimsDependencies {
  readonly database: Database;
}

/**
 * Reads whether claims are held, for the API.
 * @param database The database.
 * @returns The route's answer.
 */
async function shown(database: Database): Promise<OutputOf<'claims'>> {
  const state = await holdState(database);
  return {
    held: state.open !== undefined,
    by: state.open?.by ?? null,
    since: state.open?.since.toISOString() ?? null,
    reason: state.open?.reason ?? null,
    active: state.active,
  };
}

/**
 * Builds the handler that reads whether claims are held and how many runs are still claimed or running.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createClaims(dependencies: ClaimsDependencies): Handler<'claims'> {
  return async () => ok(await shown(dependencies.database));
}

/**
 * Builds the handler that holds claims: no worker claims a run, and runs already claimed or running carry on.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createClaimsHold(dependencies: ClaimsDependencies): Handler<'claimsHold'> {
  return async (input, context) => {
    const held = await transaction(dependencies.database, (open) =>
      holdClaims(open, memberOf(context.scope), input.reason ?? null),
    );
    return held.ok ? ok(await shown(dependencies.database)) : held;
  };
}

/**
 * Builds the handler that releases the claim hold.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createClaimsRelease(dependencies: ClaimsDependencies): Handler<'claimsRelease'> {
  return async (_input, context) => {
    const released = await transaction(dependencies.database, (open) =>
      releaseClaims(open, memberOf(context.scope)),
    );
    return released.ok ? ok(await shown(dependencies.database)) : released;
  };
}
