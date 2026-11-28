import type { ErrorCatalog } from '@edgar/core';

/** Every failure the database package returns, by code. */
export const errors = {
  error_database_url_invalid: {
    kind: 'invalid',
    description: '#{variable} is not a postgres:// URL.',
    fix: 'Set #{variable} to postgres://user:password@host:port/database.',
  },
  error_database_unavailable: {
    kind: 'unavailable',
    description: 'The database cannot be reached.',
    fix: 'Start it (`docker compose up -d database` in the Edgar repository), or fix the host and port in the URL.',
  },
  error_database_authentication_failed: {
    kind: 'unauthenticated',
    description: 'The database refused the user name or password.',
    fix: 'Fix the user and password in the URL.',
  },
  error_database_not_found: {
    kind: 'not_found',
    description: 'The database named in the URL does not exist.',
    fix: 'Create it, or fix the database name in the URL.',
  },
  error_database_unreadable: {
    kind: 'internal',
    description: 'The database answered in a shape Edgar does not expect.',
    fix: "Use the ParadeDB image pinned in the Edgar repository's compose.yaml.",
  },
  error_database_too_old: {
    kind: 'invalid',
    description: 'Postgres #{major} is too old; Edgar needs 18 or newer.',
    fix: "Use the ParadeDB image pinned in the Edgar repository's compose.yaml.",
  },
  error_database_extension_missing: {
    kind: 'invalid',
    description: 'The database does not offer the #{extension} extension.',
    fix: "Use the ParadeDB image pinned in the Edgar repository's compose.yaml.",
  },
  error_database_unique_violation: {
    kind: 'conflict',
    description: 'Another row already holds this unique value.',
    fix: 'Use the row that exists, or change the value that must be unique.',
  },
  error_database_foreign_key_violation: {
    kind: 'conflict',
    description: 'The change refers to a missing row, or removes a row still referred to.',
    fix: 'Create the row it refers to first, or archive the row instead of removing it.',
  },
  error_database_exclusion_violation: {
    kind: 'conflict',
    description: 'The change overlaps a row it must not overlap.',
    fix: 'Change the value so it no longer overlaps.',
  },
  error_database_check_violation: {
    kind: 'rejected',
    description: 'The change breaks a rule the database checks.',
    fix: 'Fix the value the named constraint refuses.',
  },
  error_database_not_null_violation: {
    kind: 'invalid',
    description: 'The change leaves a required value empty.',
    fix: 'Give the required column a value.',
  },
  error_database_serialization_failure: {
    kind: 'conflict',
    description: 'A concurrent transaction changed the same rows.',
    fix: 'Run the operation again.',
  },
  error_database_deadlock: {
    kind: 'conflict',
    description: 'The transaction waited on a transaction that waited on it.',
    fix: 'Run the operation again.',
  },
  error_database_statement_timeout: {
    kind: 'unavailable',
    description: 'A statement ran longer than the session allows.',
    fix: 'Try again later; if it keeps happening, look for a slow query or a missing index.',
  },
  error_database_lock_timeout: {
    kind: 'unavailable',
    description: 'A row stayed locked longer than the session allows.',
    fix: 'Try again later; if it keeps happening, look for a transaction that holds its locks too long.',
  },
  error_database_append_only: {
    kind: 'rejected',
    description: 'The table only takes new rows.',
    fix: 'Add a new row instead of changing or removing one.',
  },
  error_database_cancelled: {
    kind: 'unavailable',
    description: 'The operation was cancelled before it reached the database.',
    fix: 'Start the operation again if it is still wanted.',
  },
  error_database_schema_mismatch: {
    kind: 'internal',
    description: 'A table or column the query names does not exist.',
    fix: 'Run the migrations of this release: bun run database:migrate.',
  },
  error_database_permission_denied: {
    kind: 'denied',
    description: 'The database role may not do this.',
    fix: 'Connect as the application role for row changes, and as the owner only for migrations.',
  },
  error_database_invalid_value: {
    kind: 'invalid',
    description: 'A value does not have the shape its column takes.',
    fix: 'Fix the value; an id must be a UUID.',
  },
  error_database_unexpected: {
    kind: 'internal',
    description: 'The database failed in a way Edgar does not classify.',
    fix: 'Read the server log for the cause; if it repeats, report it with the server state.',
  },
  error_database_migration_failed: {
    kind: 'internal',
    description: 'The migration #{migration} failed, and the run rolled back.',
    fix: 'Read the cause, fix the migration or the database, and run the migrations again.',
  },
  error_database_application_user: {
    kind: 'invalid',
    description: 'The application database URL does not sign in as edgar_application.',
    fix: 'Set the user of the application database URL to edgar_application.',
  },
  error_database_application_password: {
    kind: 'invalid',
    description:
      'The password of the application database URL is not 16 or more letters, digits, _ or -.',
    fix: 'Set a random password of 16 or more letters, digits, _ or - in the application database URL; edgar init writes one.',
  },
  error_database_application_is_owner: {
    kind: 'invalid',
    description: 'The owner connection signs in as edgar_application, the role it must provision.',
    fix: 'Provision the application login over the owner URL, never the application URL.',
  },
  error_database_corrupt_row: {
    kind: 'internal',
    description: 'A row of #{table} (#{key}) does not match the shape Edgar expects.',
    fix: 'Repair the row, or restore it from a backup.',
  },
} as const satisfies ErrorCatalog;
