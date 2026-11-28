import { err, fromPromise, ok, problem, type Problem, type Result, type Secret } from '@edgar/core';
import { sql, type Kysely } from 'kysely';
import { errors } from '../error';
import { classify } from '../postgres/connection';
import { scramVerifier } from '../postgres/scram';
import { parseDatabaseURL } from '../postgres/url';

const applicationRole = 'edgar_application';

const applicationVariable = 'EDGAR_APPLICATION_DATABASE_URL';

const safePassword = /^[A-Za-z0-9_-]{16,}$/;

/**
 * Reads the password of an application URL, refusing a URL that does not sign in as edgar_application with a safe password; ALTER ROLE takes no bound parameter, so only a verifier of a password of these characters is ever inlined.
 * @param applicationUrl The application database URL.
 * @returns The password, or why the URL is refused; neither echoes the URL.
 */
function applicationPassword(applicationUrl: Secret): Result<string, Problem> {
  const parsed = parseDatabaseURL(applicationUrl.reveal(), applicationVariable);
  if (!parsed.ok) {
    return err(problem(errors, 'error_database_url_invalid', { variable: applicationVariable }));
  }
  const url = new URL(parsed.value);
  if (url.username !== applicationRole)
    return err(problem(errors, 'error_database_application_user'));
  if (!safePassword.test(url.password))
    return err(problem(errors, 'error_database_application_password'));
  return ok(url.password);
}

/**
 * Gives edgar_application a login with the password of the application URL, sending only its SCRAM verifier, so a failed statement in the server log never shows the password; running it again sets the same password with a new salt.
 * @param owner A connection signed in as the schema owner.
 * @param applicationUrl The application database URL.
 * @returns Nothing, or why the URL is refused or the database failed.
 */
export async function provisionApplicationLogin(
  owner: Kysely<unknown>,
  applicationUrl: Secret,
): Promise<Result<void, Problem>> {
  const password = applicationPassword(applicationUrl);
  if (!password.ok) return password;
  const signedIn = await fromPromise(
    () => sql<{ name: string }>`SELECT current_user AS name`.execute(owner),
    classify('statement'),
  );
  if (!signedIn.ok) return signedIn;
  if (signedIn.value.rows[0]?.name === applicationRole) {
    return err(problem(errors, 'error_database_application_is_owner'));
  }
  const verifier = await scramVerifier(password.value, crypto.getRandomValues(new Uint8Array(16)));
  const altered = await fromPromise(
    () =>
      sql`ALTER ROLE ${sql.id(applicationRole)} LOGIN PASSWORD ${sql.lit(verifier)}`.execute(owner),
    classify('statement'),
  );
  return altered.ok ? ok(undefined) : altered;
}
