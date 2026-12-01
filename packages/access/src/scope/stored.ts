import { ProjectName, type AccessSection } from '@edgar/configuration';
import type { Database, MemberRole } from '@edgar/database';
import { rolesOf, type Roles } from './grants';

/** A member row as stored roles read it: its id, email, and workspace role, unset until edgar.toml seeds it. */
export interface StoredMember {
  readonly id: string;
  readonly email: string;
  readonly role: MemberRole | null;
}

type Grant = AccessSection['grants'][number];

/**
 * Keeps the stored project grants whose project is a valid project name.
 * @param rows The grants as stored.
 * @returns The grants with parsed project names.
 */
function parsedGrants<Row extends { readonly project: string; readonly role: MemberRole }>(
  rows: readonly Row[],
): readonly (Omit<Row, 'project'> & { readonly project: ProjectName })[] {
  return rows.flatMap((row) => {
    const project = ProjectName.safeParse(row.project);
    return project.success ? [{ ...row, project: project.data }] : [];
  });
}

/**
 * Reads the project grants a member holds in the database.
 * @param reader The database or an open transaction.
 * @param member The member's id.
 * @returns The grants by project name.
 */
async function projectGrants(
  reader: Database,
  member: string,
): Promise<readonly { readonly project: ProjectName; readonly role: MemberRole }[]> {
  const rows = await reader
    .selectFrom('member_grants')
    .select(['project', 'role'])
    .where('member_id', '=', member)
    .execute();
  return parsedGrants(rows);
}

/**
 * Writes the roles edgar.toml gives a member whose roles were never stored, so from now on the database holds them; a member already seeded is left as is.
 * @param open The open transaction.
 * @param member The member row.
 * @param access The parsed `[access]` section, the seed.
 * @returns Nothing.
 */
export async function seedRoles(
  open: Database,
  member: StoredMember,
  access: AccessSection,
): Promise<void> {
  if (member.role !== null) return;
  const seed = rolesOf(access, member.email);
  const seeded = await open
    .updateTable('members')
    .set({ role: seed.workspace })
    .where('id', '=', member.id)
    .where('role', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (seeded === undefined || seed.projects.size === 0) return;
  await open
    .insertInto('member_grants')
    .values([...seed.projects].map(([project, role]) => ({ member_id: member.id, project, role })))
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/**
 * Reads a member's roles: the stored ones, or those edgar.toml gives them while nothing is stored yet.
 * @param reader The database or an open transaction.
 * @param member The member row.
 * @param access The parsed `[access]` section, the seed.
 * @returns The roles.
 */
export async function storedRoles(
  reader: Database,
  member: StoredMember,
  access: AccessSection,
): Promise<Roles> {
  if (member.role === null) return rolesOf(access, member.email);
  const grants = await projectGrants(reader, member.id);
  return rolesOf(
    {
      default_role: 'none',
      grants: [
        { email: member.email, role: member.role },
        ...grants.map((grant) => ({ email: member.email, ...grant })),
      ],
    },
    member.email,
  );
}

/**
 * Builds `[access]` as it stands now: every member whose roles are stored holds exactly those, keeping the GitHub id edgar.toml links to their email; everyone else holds what edgar.toml gives them.
 * shortcut: reads every active member and grant on each call; keep a per-pass copy if workspaces grow to thousands of members.
 * @param reader The database or an open transaction.
 * @param access The parsed `[access]` section, the seed.
 * @returns The section, in the shape every role reader takes.
 */
export async function storedAccess(
  reader: Database,
  access: AccessSection,
): Promise<AccessSection> {
  const members = await reader
    .selectFrom('members')
    .select(['email', 'role'])
    .where('archived_at', 'is', null)
    .where('role', 'is not', null)
    .execute();
  const grants = parsedGrants(
    await reader
      .selectFrom('member_grants')
      .innerJoin('members', 'members.id', 'member_grants.member_id')
      .select(['members.email', 'member_grants.project', 'member_grants.role'])
      .where('members.archived_at', 'is', null)
      .where('members.role', 'is not', null)
      .execute(),
  );
  const stored = new Set(members.map((member) => member.email));
  const linked = new Map(access.grants.flatMap((grant) => linkOf(grant)));
  const own = (email: string) => {
    const id = linked.get(email);
    return id === undefined ? {} : { github_id: id };
  };
  return {
    default_role: access.default_role,
    grants: [
      ...access.grants.filter((grant) => !stored.has(grant.email)),
      ...members.flatMap((member) =>
        member.role === null
          ? []
          : [{ email: member.email, role: member.role, ...own(member.email) }],
      ),
      ...grants.map((grant) => ({ ...grant, ...own(grant.email) })),
    ],
  };
}

/**
 * Reads the GitHub id a workspace grant links to its email.
 * @param grant The grant.
 * @returns The email and id, or nothing when the grant links none.
 */
function linkOf(grant: Grant): readonly (readonly [string, number])[] {
  return grant.github_id === undefined ? [] : [[grant.email, grant.github_id]];
}
