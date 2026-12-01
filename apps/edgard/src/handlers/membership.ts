import { rolesOf } from '@edgar/access';
import { withGrant, type AccessSection } from '@edgar/configuration';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { listCredentials, retireCredential } from '@edgar/runtime';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { memberOf } from './access';
import { editSettings, parseSettings } from './settings';

/** What leaving the workspace needs: the database the members and their keys live in, and the workspace root edgar.toml lives in. */
export interface MembershipDependencies {
  readonly database: Database;
  readonly root: string;
}

/**
 * Counts the people other than one email that a workspace's `[access]` makes admins: every email with a grant and every member not archived. People are counted by email, since a grant names an email and a member row holds one.
 * @param database The database.
 * @param access The `[access]` section.
 * @param email The email to leave out.
 * @returns The count, or the database failure.
 */
async function adminsBesides(
  database: Database,
  access: AccessSection,
  email: string,
): Promise<Result<number, Problem>> {
  const rows = await read(database, (reader) =>
    reader.selectFrom('members').select('email').where('archived_at', 'is', null).execute(),
  );
  if (!rows.ok) return rows;
  const emails = new Set([...access.grants, ...rows.value].map((row) => row.email));
  emails.delete(email);
  return ok([...emails].filter((other) => rolesOf(access, other).workspace === 'admin').length);
}

/**
 * Sets every grant of an email to none in edgar.toml, as removing a member does, unless it is a workspace admin and no other admin would be left.
 * @param database The database.
 * @param content edgar.toml as it is now.
 * @param email The leaving email.
 * @returns The new text, `error_last_admin`, `error_settings_invalid`, or the database failure.
 */
async function withoutGrant(
  database: Database,
  content: string,
  email: string,
): Promise<Result<string, Problem>> {
  const after = withGrant(content, email, 'none');
  const [before, next] = [parseSettings(content), parseSettings(after)];
  if (!before.ok) return before;
  if (!next.ok) return next;
  if (rolesOf(before.value.access, email).workspace !== 'admin') return ok(after);
  const others = await adminsBesides(database, next.value.access, email);
  if (!others.ok) return others;
  return others.value > 0 ? ok(after) : err(problem(errors, 'error_last_admin', { email }));
}

/**
 * Retires every model key a member stored, one by one as removing a key does; a key retired meanwhile is not counted.
 * @param database The database.
 * @param member The member.
 * @returns How many keys this call retired, or the failure that stopped it.
 */
async function retireKeys(database: Database, member: MemberId): Promise<Result<number, Problem>> {
  const listed = await listCredentials(database, member);
  if (!listed.ok) return listed;
  let removed = 0;
  for (const key of listed.value) {
    const retired = await retireCredential(database, member, key.id);
    if (retired.ok) removed += 1;
    else if (retired.error.code !== 'error_credential_not_found') return retired;
  }
  return ok(removed);
}

/**
 * Builds the handler that takes the caller out of the workspace: their grants in edgar.toml become none through the one writer of that file, then their stored model keys are retired. Runs they started keep going and stay in history; a run that paid with their key finds no key at its next model call. edgard reads edgar.toml when it starts, so the grant takes effect at its next restart, as removing a member does.
 * @param dependencies The database and the workspace root.
 * @returns The handler.
 */
export function createAccountLeave(dependencies: MembershipDependencies): Handler<'accountLeave'> {
  const { database, root } = dependencies;
  return async (_input, context) => {
    const member = memberOf(context.scope);
    if (member === undefined) return err(problem(errors, 'error_account_member_only'));
    const email = context.scope.email;
    const written = await editSettings(root, (saved) =>
      withoutGrant(database, saved.content, email),
    );
    if (!written.ok) return written;
    const removed = await retireKeys(database, member);
    return removed.ok ? ok({ left: true, keysRemoved: removed.value }) : removed;
  };
}
