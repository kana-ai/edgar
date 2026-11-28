import { PostgresDialect } from 'kysely';
import { defineConfig } from 'kysely-ctl';
import pg from 'pg';
import { migrations } from './src/migrate/list';
import { migrationOptions } from './src/migrate/run';

const url = process.env['EDGAR_DATABASE_OWNER_URL'];
if (url === undefined) throw new Error('EDGAR_DATABASE_OWNER_URL is not set');

/** The kysely-ctl setup: migrations run as the schema owner on one connection. */
export default defineConfig({
  dialect: new PostgresDialect({
    pool: new pg.Pool({ connectionString: url, max: 1, options: migrationOptions }),
  }),
  migrations: { provider: { getMigrations: async () => migrations } },
});
