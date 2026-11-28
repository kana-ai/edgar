import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { err, fromPromise, ok, type Result } from '@edgar/core';
import { sql } from 'kysely';
import { databaseURL, serverURL } from '../harness/fresh';
import type { DatabaseURL } from '../postgres/url';
import { migrateToLatest, openMigrationDatabase } from './run';

const packageFolder = fileURLToPath(new URL('../../', import.meta.url));
const generatedFile = fileURLToPath(new URL('../../generated/database.ts', import.meta.url));

const codegenArguments = [
  '--dialect',
  'postgres',
  '--url',
  'env(EDGAR_DRIFT_DATABASE_URL)',
  '--type-mapping',
  '{"int8":"number"}',
  '--include-pattern',
  'public.*',
  '--exclude-pattern',
  'public.{kysely_migration*,pg_stat_statements*}',
  '--log-level',
  'silent',
  '--print',
];

/**
 * Runs an installed tool and collects what it prints.
 * @param command The tool and its arguments.
 * @param input What to send on its standard input, if anything.
 * @param environment Extra environment variables.
 * @returns Its output, or a line saying which tool failed.
 */
async function capture(
  command: readonly string[],
  input: string | undefined,
  environment: Readonly<Record<string, string>> = {},
): Promise<Result<string, string>> {
  const child = Bun.spawn([...command], {
    cwd: packageFolder,
    env: { ...Bun.env, ...environment },
    stdin: input === undefined ? 'ignore' : new Blob([input]),
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const output = await new Response(child.stdout).text();
  return (await child.exited) === 0 ? ok(output) : err(`${command[0] ?? 'tool'} failed`);
}

/**
 * Generates the table types of a migrated database, formatted like the committed file.
 * @param url The migrated database.
 * @returns The file text, or which step failed.
 */
async function generate(url: DatabaseURL): Promise<Result<string, string>> {
  const generated = await capture(['kysely-codegen', ...codegenArguments], undefined, {
    EDGAR_DRIFT_DATABASE_URL: url,
    DOTENV_CONFIG_QUIET: 'true',
  });
  if (!generated.ok) return generated;
  return capture(['oxfmt', '--stdin-filepath', generatedFile], generated.value);
}

/**
 * Creates a throwaway database from template0, migrates it, generates its types, and drops it.
 * @returns The generated file text, or which step failed.
 */
async function generateFromThrowaway(): Promise<Result<string, string>> {
  const server = serverURL();
  const name = `edgar_drift_${randomUUID().replaceAll('-', '')}`;
  await using owner = openMigrationDatabase(server);
  await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(owner);
  const url = databaseURL(server, name);
  const migration = openMigrationDatabase(url);
  const migrated = await migrateToLatest(migration);
  await migration.destroy();
  const generated = migrated.ok ? await generate(url) : err(migrated.error.message);
  await sql`DROP DATABASE ${sql.id(name)} WITH (FORCE)`.execute(owner);
  return generated;
}

/**
 * Compares the generated types of the migrations with the committed file, or rewrites the file.
 * @param rewrite Whether to write the file instead of comparing.
 * @returns The exit code: 0 when they match or the file was written.
 */
async function run(rewrite: boolean): Promise<number> {
  const generated = await generateFromThrowaway();
  if (!generated.ok) {
    console.error(generated.error);
    return 1;
  }
  if (rewrite) {
    await writeFile(generatedFile, generated.value);
    return 0;
  }
  const committed = await fromPromise(
    () => readFile(generatedFile, 'utf8'),
    () => '',
  );
  if (committed.ok && committed.value === generated.value) return 0;
  await Bun.spawn(['diff', '-u', generatedFile, '-'], {
    stdin: new Blob([generated.value]),
    stdout: 'inherit',
  }).exited;
  console.error('generated/database.ts does not match the migrations; run bun run database:types');
  return 1;
}

if (import.meta.main) process.exitCode = await run(process.argv.includes('--write'));
