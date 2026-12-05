import type { OutputOf } from '@edgar/contracts';
import { transaction, type Database } from '@edgar/database';
import {
  allowCard,
  disallowCard,
  pauseState,
  pauseWork,
  resumeWork,
  type PauseRecord,
} from '@edgar/engine';
import { ok, runId, type MemberId } from '@edgar/core';
import type { Scope } from '@edgar/access';
import type { Handler } from '../http/pipeline';

/** What the pause handlers need: the database. */
export interface PauseDependencies {
  readonly database: Database;
}

/**
 * Shapes one pause for the API.
 * @param record The pause.
 * @returns The route's pause entry.
 */
function entryOf(record: PauseRecord): OutputOf<'pause'>['lately'][number] {
  return {
    by: record.by,
    at: record.at.toISOString(),
    reason: record.reason,
    resumedBy: record.resumedBy,
    resumedAt: record.resumedAt?.toISOString() ?? null,
  };
}

/**
 * Reads whether new work is paused, for the API.
 * @param database The database.
 * @returns The route's answer.
 */
async function shown(database: Database): Promise<OutputOf<'pause'>> {
  const state = await pauseState(database);
  return {
    paused: state.open === undefined ? null : entryOf(state.open),
    allowed: [...state.allowed],
    waiting: state.waiting,
    running: state.running,
    lately: state.lately.map(entryOf),
  };
}

/**
 * Finds the member behind a request, or none for the server's own command line, which an Admin runs on the host.
 * @param scope The request's scope.
 * @returns The member, or null.
 */
export function memberOf(scope: Scope): MemberId | null {
  return scope.principal.kind === 'member' ? scope.principal.member : null;
}

/**
 * Builds the handler that reads whether new work is paused.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createPause(dependencies: PauseDependencies): Handler<'pause'> {
  return async () => ok(await shown(dependencies.database));
}

/**
 * Builds the handler that pauses new work: runs that never started wait, and runs under way carry on.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createPauseStart(dependencies: PauseDependencies): Handler<'pauseStart'> {
  return async (input, context) => {
    const paused = await transaction(dependencies.database, (open) =>
      pauseWork(open, memberOf(context.scope), input.reason),
    );
    return paused.ok ? ok(await shown(dependencies.database)) : paused;
  };
}

/**
 * Builds the handler that resumes new work.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createPauseEnd(dependencies: PauseDependencies): Handler<'pauseEnd'> {
  return async (_input, context) => {
    const resumed = await transaction(dependencies.database, (open) =>
      resumeWork(open, memberOf(context.scope)),
    );
    return resumed.ok ? ok(await shown(dependencies.database)) : resumed;
  };
}

/**
 * Builds the handler that adds the card of one run to the cards the open pause lets start, while every other card stays paused.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createPauseAllow(dependencies: PauseDependencies): Handler<'pauseAllow'> {
  return async (input, context) => {
    const allowed = await transaction(dependencies.database, (open) =>
      allowCard(open, memberOf(context.scope), runId.parse(input.runId)),
    );
    return allowed.ok ? ok(await shown(dependencies.database)) : allowed;
  };
}

/**
 * Builds the handler that takes back the card of one run from the cards the open pause lets start, or every card when the input names no run.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createPauseDisallow(dependencies: PauseDependencies): Handler<'pauseDisallow'> {
  return async (input, context) => {
    const run = input.runId === undefined ? undefined : runId.parse(input.runId);
    const cleared = await transaction(dependencies.database, (open) =>
      disallowCard(open, memberOf(context.scope), run),
    );
    return cleared.ok ? ok(await shown(dependencies.database)) : cleared;
  };
}
