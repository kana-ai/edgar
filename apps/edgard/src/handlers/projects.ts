import type { Scope } from '@edgar/access';
import { ProjectName } from '@edgar/configuration';
import { ok, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';

/** The slugs of the projects a member may see, by project id. */
export type Visible = ReadonlyMap<string, string>;

/**
 * Tells whether a member may see a project: a project where their role is none does not exist for them.
 * @param scope The member's scope.
 * @param slug The project's slug, its name in `edgar.toml`.
 * @returns True when the member holds a role in the project.
 */
export function canSee(scope: Scope, slug: string): boolean {
  const name = ProjectName.safeParse(slug);
  return name.success && scope.roleIn(name.data) !== 'none';
}

/**
 * Tells whether a member may see what runs cost: every cost is an estimate at API list prices, whatever credential served it, so only a workspace Admin sees one.
 * @param scope The member's scope.
 * @returns True for a workspace Admin and the local principal.
 */
export function seesCosts(scope: Scope): boolean {
  return scope.roleIn(undefined) === 'admin';
}

/**
 * Reads the projects a member may see, archived ones included, since their runs stay readable.
 * @param database The typed database.
 * @param scope The member's scope.
 * @returns The visible projects, or the database failure.
 */
export async function visibleProjects(
  database: Database,
  scope: Scope,
): Promise<Result<Visible, DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    reader.selectFrom('projects').select(['id', 'slug']).execute(),
  );
  if (!rows.ok) return rows;
  const seen = rows.value.filter((row) => canSee(scope, row.slug));
  return ok(new Map(seen.map((row) => [row.id, row.slug])));
}

/**
 * Reads the projects a member may see that are not archived, the only ones a new run may start in, since no worker takes a run of an archived project.
 * @param database The typed database.
 * @param scope The member's scope.
 * @returns The live visible projects, or the database failure.
 */
export async function liveProjects(
  database: Database,
  scope: Scope,
): Promise<Result<Visible, DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    reader.selectFrom('projects').select(['id', 'slug']).where('archived_at', 'is', null).execute(),
  );
  if (!rows.ok) return rows;
  const seen = rows.value.filter((row) => canSee(scope, row.slug));
  return ok(new Map(seen.map((row) => [row.id, row.slug])));
}
