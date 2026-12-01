import { sql, type Kysely } from 'kysely';

/**
 * Adds the invitations an Admin sends: one email, the workspace role it gives, who sent it and until when it waits; at most one waits per email, and a sign-in whose verified email matches accepts it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE invitations (
      id          uuid NOT NULL DEFAULT uuidv7(),
      email       text NOT NULL,
      role        text NOT NULL,
      status      text NOT NULL DEFAULT 'pending',
      invited_by  uuid NULL REFERENCES members (id),
      created_at  timestamptz(3) NOT NULL DEFAULT now(),
      expires_at  timestamptz(3) NOT NULL,
      answered_at timestamptz(3) NULL,
      CONSTRAINT invitations_pkey PRIMARY KEY (id),
      CONSTRAINT invitations_email_check CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
      CONSTRAINT invitations_role_check CHECK (role IN ('viewer','operator','admin')),
      CONSTRAINT invitations_status_check CHECK (status IN ('pending','accepted','revoked')),
      CONSTRAINT invitations_expiry_check CHECK (expires_at > created_at),
      CONSTRAINT invitations_answered_check CHECK ((status = 'pending') = (answered_at IS NULL))
    );
    CREATE UNIQUE INDEX invitations_pending_unique ON invitations (email) WHERE status = 'pending';
    REVOKE DELETE ON invitations FROM edgar_application`.execute(database);
}

/**
 * Drops the invitations; pending ones are lost, and the people they named get only what edgar.toml gives them.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE invitations`.execute(database);
}
