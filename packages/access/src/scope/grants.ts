import type { AccessSection, ProjectName, Role } from '@edgar/configuration';

/** A role, or no role at all. */
export type Standing = Role | 'none';

/** The roles one email holds: in the workspace, and in each project a grant names. */
export interface Roles {
  readonly workspace: Standing;
  readonly projects: ReadonlyMap<ProjectName, Standing>;
}

/**
 * Reads the roles of one email from `[access]`: an email with no grant gets the default role; an email with any grant gets its workspace grant or none, plus each project grant.
 * @param access The parsed `[access]` section.
 * @param email The verified, lowercased email.
 * @returns The email's roles.
 */
export function rolesOf(
  access: Pick<AccessSection, 'default_role' | 'grants'>,
  email: string,
): Roles {
  const own = access.grants.filter((grant) => grant.email === email);
  const workspace =
    own.length === 0
      ? access.default_role
      : (own.find((grant) => grant.project === undefined)?.role ?? 'none');
  const projects = new Map(
    own.flatMap((grant) =>
      grant.project === undefined ? [] : [[grant.project, grant.role] as const],
    ),
  );
  return { workspace, projects };
}

/**
 * Tells whether roles give any standing at all.
 * @param roles The roles of one email.
 * @returns False when there is no workspace role and no project grant.
 */
export function holdsAnyRole(roles: Roles): boolean {
  return roles.workspace !== 'none' || [...roles.projects.values()].some((role) => role !== 'none');
}

/**
 * Caps every role at Viewer, for a proof that only reads; a place with no role keeps none.
 * @param roles The roles the member holds.
 * @returns The same places, each at most Viewer.
 */
export function readOnlyRoles(roles: Roles): Roles {
  const cap = (role: Standing): Standing => (role === 'none' ? 'none' : 'viewer');
  return {
    workspace: cap(roles.workspace),
    projects: new Map([...roles.projects].map(([project, role]) => [project, cap(role)])),
  };
}
