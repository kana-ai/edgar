import {
  authorize,
  holdsAnyRole,
  rolesOf,
  storedAccess,
  type Roles,
  type Scope,
} from '@edgar/access';
import { ProjectName, type AccessSection } from '@edgar/configuration';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { memberOf } from './access';
import { pageInMemory } from './cursor';
import { visibleProjects } from './projects';
import { phaseOf, waitsOnPerson } from './filters';

/** What the account and member handlers read from: the database, and `[access]`, the seed of roles the database does not hold yet. */
export interface AccountDependencies {
  readonly database: Database;
  readonly access: AccessSection;
}

/**
 * Builds the handler that says who is signed in, the name they gave themselves, their workspace role, how many runs wait on a person they can answer for (runs of the projects where they may answer a question), and how many runs are running in each project they can see, by name. A member with only project grants shows as a viewer.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAccount(
  dependencies: Pick<AccountDependencies, 'database'>,
): Handler<'account'> {
  const { database } = dependencies;
  return async (_input, context) => {
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const ids = [...visible.value].flatMap(([id, slug]) => {
      const name = ProjectName.safeParse(slug);
      return name.success && authorize(context.scope, 'question.answer', name.data).ok ? [id] : [];
    });
    const [counted, running, name] = await Promise.all([
      waitingIn(database, ids),
      runningIn(database, [...visible.value.keys()]),
      nameOf(database, context.scope),
    ]);
    if (!counted.ok) return counted;
    if (!running.ok) return running;
    if (!name.ok) return name;
    const projects = [...visible.value]
      .map(([id, name]) => ({ name, running: running.value.get(id) ?? 0 }))
      .sort((left, right) => left.name.localeCompare(right.name));
    const role = context.scope.roleIn(undefined);
    return ok({
      email: context.scope.email,
      name: name.value,
      role: role === 'none' ? 'viewer' : role,
      waitingOnYou: counted.value,
      running: projects.reduce((sum, project) => sum + project.running, 0),
      projects,
    });
  };
}

/**
 * Builds the handler that sets the name the caller gives themselves on their own member row, then answers their account. Only the verified caller is named; the body holds nothing else.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAccountName(
  dependencies: Pick<AccountDependencies, 'database'>,
): Handler<'accountName'> {
  const account = createAccount(dependencies);
  return async (input, context) => {
    const member = memberOf(context.scope);
    if (member === undefined) return err(problem(errors, 'error_account_member_only'));
    const named = await transaction(dependencies.database, async (open) => {
      await open
        .updateTable('members')
        .set({ name: input.name })
        .where('id', '=', member)
        .execute();
      return ok(undefined);
    });
    return named.ok ? account({}, context) : named;
  };
}

/**
 * Reads the name a member gave themselves; the local principal has none.
 * @param database The database.
 * @param scope Who asks.
 * @returns The name or null, or the database failure.
 */
async function nameOf(database: Database, scope: Scope): Promise<Result<string | null, Problem>> {
  const member = memberOf(scope);
  if (member === undefined) return ok(null);
  const row = await read(database, (reader) =>
    reader.selectFrom('members').select('name').where('id', '=', member).executeTakeFirst(),
  );
  return row.ok ? ok(row.value?.name ?? null) : row;
}

/**
 * Counts the runs that wait on a person in some projects.
 * @param database The database.
 * @param ids The projects' ids.
 * @returns The count, or the database failure.
 */
async function waitingIn(database: Database, ids: readonly string[]) {
  if (ids.length === 0) return ok(0);
  const counted = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select((select) => select.fn.countAll<number>().as('count'))
      .where('project_id', 'in', ids)
      .where(waitsOnPerson)
      .executeTakeFirst(),
  );
  return counted.ok ? ok(Number(counted.value?.count ?? 0)) : counted;
}

/**
 * Counts the running runs of each project, as the Runs page's running group counts them.
 * @param database The database.
 * @param ids The projects' ids.
 * @returns Each project id with running runs and its count, or the database failure.
 */
async function runningIn(database: Database, ids: readonly string[]) {
  if (ids.length === 0) return ok(new Map<string, number>());
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select((select) => ['project_id', select.fn.countAll<number>().as('count')])
      .where('project_id', 'in', ids)
      .where((where) => phaseOf(where, 'running'))
      .groupBy('project_id')
      .execute(),
  );
  return rows.ok ? ok(new Map(rows.value.map((row) => [row.project_id, Number(row.count)]))) : rows;
}

/**
 * Tells whether an email holds a role in at least one of the given projects.
 * @param roles The email's roles.
 * @param projects The projects to look in.
 * @returns True when one of them gives the email a role.
 */
function sharesAProject(roles: Roles, projects: readonly ProjectName[]): boolean {
  return projects.some((project) => (roles.projects.get(project) ?? roles.workspace) !== 'none');
}

/**
 * Builds the handler that lists one page of the members who hold a role, by email, with the workspace roles they hold now. A workspace admin sees everyone; anyone else sees only the members who share a project they can see. Each member carries when they last used EDGAR, to five minutes, or null when they have not since it was first recorded.
 * shortcut: every member's email is read to filter and count the visible ones before the page is cut; page in SQL when workspaces hold thousands of members.
 * @param dependencies The database and `[access]`.
 * @returns The handler.
 */
export function createMembers(dependencies: AccountDependencies): Handler<'members'> {
  const { database, access } = dependencies;
  return async (input, context) => {
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const projects = [...visible.value.values()].flatMap((slug) => {
      const name = ProjectName.safeParse(slug);
      return name.success ? [name.data] : [];
    });
    const admin = context.scope.roleIn(undefined) === 'admin';
    const rows = await read(database, async (reader) => ({
      emails: await reader
        .selectFrom('members')
        .select(['email', 'last_seen_at'])
        .where('archived_at', 'is', null)
        .execute(),
      now: await storedAccess(reader, access),
    }));
    if (!rows.ok) return rows;
    const roles = (email: string) => rolesOf(rows.value.now, email);
    const seen = new Map(rows.value.emails.map((row) => [row.email, row.last_seen_at]));
    const shown = rows.value.emails
      .map((row) => row.email)
      .filter((email) => holdsAnyRole(roles(email)))
      .filter((email) => admin || sharesAProject(roles(email), projects))
      .toSorted((left, right) => (left < right ? -1 : 1));
    const page = pageInMemory(shown, (email) => email, input);
    return ok({
      members: page.rows.map((email) => ({
        email,
        role: roles(email).workspace,
        lastSeenAt: seen.get(email)?.toISOString() ?? null,
      })),
      count: page.count,
      nextCursor: page.nextCursor,
    });
  };
}
