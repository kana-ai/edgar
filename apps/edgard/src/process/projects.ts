import type { Project } from '@edgar/configuration';
import { ok, type Result } from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';

/** What a project sync changed: names upserted and names archived. */
export interface ProjectSync {
  readonly active: readonly string[];
  readonly archived: readonly string[];
}

/**
 * Fingerprints a project's parsed `edgar.toml`, so a row shows which configuration it was synced from.
 * @param project The project.
 * @returns The sha256 of its parsed file, as hex.
 */
export function projectDigest(project: Project): string {
  return createHash('sha256').update(JSON.stringify(project.file)).digest('hex');
}

/**
 * Makes the projects table match the workspace in one transaction: one active row per project name, its name, folder and digest kept current; a project no longer listed is archived, never deleted. The archive time is the database's clock, the one `created_at` comes from, so a host clock behind it cannot break the row's check.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The names kept active and the names archived, or the database failure.
 */
export async function syncProjects(
  database: Database,
  projects: readonly Project[],
): Promise<Result<ProjectSync, DatabaseFailure>> {
  return transaction(database, async (open) => {
    for (const project of projects) {
      const slug = project.file.project.name;
      const row = { name: slug, path: `projects/${slug}`, config_digest: projectDigest(project) };
      await open
        .insertInto('projects')
        .values({ slug, ...row })
        .onConflict((conflict) =>
          conflict.column('slug').where('archived_at', 'is', null).doUpdateSet(row),
        )
        .execute();
    }
    const active = projects.map((project) => project.file.project.name);
    const stale = open
      .updateTable('projects')
      .set({ archived_at: sql<Date>`now()` })
      .where('archived_at', 'is', null);
    const archived = await (active.length === 0 ? stale : stale.where('slug', 'not in', active))
      .returning('slug')
      .execute();
    return ok({ active, archived: archived.map((entry) => entry.slug) });
  });
}
