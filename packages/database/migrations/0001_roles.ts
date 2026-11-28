import { sql, type Kysely } from 'kysely';

/**
 * Creates the group role the daemon's login role joins, unless the cluster has it, with select, insert and update on every table later migrations create; a table whose rows may be deleted grants DELETE itself.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'edgar_application') THEN
        CREATE ROLE edgar_application NOLOGIN;
      END IF;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      NULL;
    END
    $$;
    GRANT USAGE ON SCHEMA public TO edgar_application;
    GRANT SELECT ON public.kysely_migration TO edgar_application;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO edgar_application;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO edgar_application`.execute(
    database,
  );
}

/**
 * Takes back the group role's rights in this database and keeps the role, which other databases of the cluster may still use.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM edgar_application;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM edgar_application;
    REVOKE ALL ON public.kysely_migration FROM edgar_application;
    REVOKE ALL ON SCHEMA public FROM edgar_application`.execute(database);
}
