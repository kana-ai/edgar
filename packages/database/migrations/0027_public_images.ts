import { sql, type Kysely } from 'kysely';

/**
 * Gives an artifact an optional public name: 32 random hex characters and an image extension, unique across runs, under which the server shows a kept evidence image to anyone without sign-in.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE artifacts ADD COLUMN public_name text NULL;
    ALTER TABLE artifacts ADD CONSTRAINT artifacts_public_name_check
      CHECK (public_name ~ '^[0-9a-f]{32}[.](png|jpg|webp)$');
    ALTER TABLE artifacts ADD CONSTRAINT artifacts_public_name_unique UNIQUE (public_name)`.execute(
    database,
  );
}

/**
 * Drops the public names; no kept image is shown any more.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE artifacts DROP COLUMN public_name`.execute(database);
}
