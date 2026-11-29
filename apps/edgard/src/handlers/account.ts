import { authorize, type Roles } from '@edgar/access';
import { ProjectName } from '@edgar/configuration';
import { ok } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import type { Handler } from '../http/pipeline';
import { pageInMemory } from './cursor';
import { visibleProjects } from './projects';
import { waitsOnPerson } from './runs';

/** What the account and member handlers read from: the database, and each email's roles from `[access]`. */
export interface AccountDependencies {
  readonly database: Database;
  readonly rolesOf: (email: string) => Roles;
}

/**
 * Builds the handler that says who is signed in, their workspace role, and how many runs wait on a person they can answer for: runs of the projects where they may answer a question. A member with only project grants shows as a viewer.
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
    const counted =
      ids.length === 0
        ? ok(undefined)
        : await read(database, (reader) =>
            reader
              .selectFrom('runs')
              .select((select) => select.fn.countAll<number>().as('count'))
              .where('project_id', 'in', ids)
              .where(waitsOnPerson)
              .executeTakeFirst(),
          );
    if (!counted.ok) return counted;
    const role = context.scope.roleIn(undefined);
    return ok({
      email: context.scope.email,
      role: role === 'none' ? 'viewer' : role,
      waitingOnYou: counted.value?.count ?? 0,
    });
  };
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
 * Builds the handler that lists one page of the members who are not archived, by email, with their workspace roles. A workspace admin sees everyone; anyone else sees only the members who share a project they can see. No table records when a member was last seen, so that is null.
 * shortcut: every member's email is read to filter and count the visible ones before the page is cut; page in SQL when workspaces hold thousands of members.
 * @param dependencies The database and the role lookup.
 * @returns The handler.
 */
export function createMembers(dependencies: AccountDependencies): Handler<'members'> {
  const { database, rolesOf } = dependencies;
  return async (input, context) => {
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const projects = [...visible.value.values()].flatMap((slug) => {
      const name = ProjectName.safeParse(slug);
      return name.success ? [name.data] : [];
    });
    const admin = context.scope.roleIn(undefined) === 'admin';
    const rows = await read(database, (reader) =>
      reader.selectFrom('members').select('email').where('archived_at', 'is', null).execute(),
    );
    if (!rows.ok) return rows;
    const shown = rows.value
      .map((row) => row.email)
      .filter((email) => admin || sharesAProject(rolesOf(email), projects))
      .toSorted((left, right) => (left < right ? -1 : 1));
    const page = pageInMemory(shown, (email) => email, input);
    return ok({
      members: page.rows.map((email) => ({
        email,
        role: rolesOf(email).workspace,
        lastSeenAt: null,
      })),
      count: page.count,
      nextCursor: page.nextCursor,
    });
  };
}
