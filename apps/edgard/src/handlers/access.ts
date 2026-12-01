import type { Scope } from '@edgar/access';
import { ProjectName } from '@edgar/configuration';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { errors } from '../error';

/**
 * Names the member a scope speaks for; the local socket is nobody's chat.
 * @param scope Who asks.
 * @returns The member's id, or undefined for the local principal.
 */
export function memberOf(scope: Scope): MemberId | undefined {
  return scope.principal.kind === 'member' ? scope.principal.member : undefined;
}

/**
 * Tells whether a member may ask Edgar in a project: Operator or above there.
 * @param scope Who asks.
 * @param slug The project's slug.
 * @returns True for an operator or admin of the project.
 */
export function canSend(scope: Scope, slug: string): boolean {
  const name = ProjectName.safeParse(slug);
  const role = name.success ? scope.roleIn(name.data) : 'none';
  return role === 'operator' || role === 'admin';
}

/**
 * Refuses a sender who is not an operator of the project.
 * @param scope Who sends.
 * @param slug The project.
 * @returns Nothing, or error_chat_send_denied.
 */
export function sendable(scope: Scope, slug: string): Result<undefined, Problem> {
  if (canSend(scope, slug)) return ok(undefined);
  const name = ProjectName.safeParse(slug);
  const role = name.success ? scope.roleIn(name.data) : 'none';
  return err(problem(errors, 'error_chat_send_denied', { project: slug, role }));
}

/** Reads the name a caller shows as. */
export type FindName = (scope: Scope) => Promise<Result<string, Problem>>;

/**
 * Builds the read of a caller's name: a member's display name, else their email; the local principal is `local`.
 * @param database The typed database.
 * @returns The read.
 */
export function createFindName(database: Database): FindName {
  return async (scope) => {
    const member = memberOf(scope);
    if (member === undefined) return ok('local');
    const row = await read(database, (reader) =>
      reader
        .selectFrom('members')
        .select('display_name')
        .where('id', '=', member)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    return ok(row.value?.display_name ?? scope.email);
  };
}
