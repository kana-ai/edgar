import { sql, type Kysely } from 'kysely';

/**
 * Lets a member store an OpenAI subscription, a ChatGPT login from codex login, and lets the application role save the sealed value of a credential, since a ChatGPT login's refresh token rotates each time it is renewed.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE credentials DROP CONSTRAINT credentials_subscription_check;
    GRANT UPDATE (sealed) ON credentials TO edgar_application`.execute(database);
}

/**
 * Retires every stored ChatGPT login, which the older proxy cannot send, takes back the right to change a sealed value, and refuses new OpenAI subscriptions again; the retired rows stay, so the proxy keeps redacting their tokens.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE credentials SET state = 'retired', limited_until = NULL, updated_at = now()
      WHERE provider = 'openai' AND kind = 'subscription';
    REVOKE UPDATE (sealed) ON credentials FROM edgar_application;
    ALTER TABLE credentials
      ADD CONSTRAINT credentials_subscription_check CHECK (kind = 'api_key' OR provider = 'anthropic') NOT VALID`.execute(
    database,
  );
}
