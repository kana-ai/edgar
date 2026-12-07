import {
  err,
  memberId,
  ok,
  problem,
  type MembershipGate,
  type MembershipIntent,
} from '@edgar/core';
import { AccessSection, ProjectName } from '@edgar/configuration';
import { asOwner, freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { errors } from '../../src/error';
import { resolveMember } from '../../src/request/member';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const everyone = AccessSection.parse({ default_role: 'viewer' });
const nobody = AccessSection.parse({ default_role: 'none' });

/**
 * Stores an invitation for an email.
 * @param email The invited email.
 * @param days In how many days it expires; below zero, it already has.
 * @returns Nothing.
 */
async function invite(email: string, days = 7): Promise<void> {
  const created = new Date(Date.now() + Math.min(days, 0) * 86_400_000 - 60_000);
  await database
    .insertInto('invitations')
    .values({
      email,
      role: 'operator',
      created_at: created,
      expires_at: new Date(Date.now() + days * 86_400_000),
    })
    .execute();
}

/**
 * Reads the states of the invitations sent to an email.
 * @param email The email.
 * @returns Their states.
 */
async function invitationsOf(email: string): Promise<readonly string[]> {
  const rows = await database
    .selectFrom('invitations')
    .select('status')
    .where('email', '=', email)
    .execute();
  return rows.map((row) => row.status);
}

/**
 * Builds a membership gate that records each intent it is asked about.
 * @param admits Whether it admits.
 * @returns The gate and the intents it was asked about.
 */
function recordingGate(admits: boolean): {
  readonly gate: MembershipGate;
  readonly asked: MembershipIntent[];
} {
  const asked: MembershipIntent[] = [];
  const gate: MembershipGate = {
    admit: async (_identity, intent) => {
      asked.push(intent);
      return admits ? ok(undefined) : err(problem(errors, 'error_access_refused'));
    },
  };
  return { gate, asked };
}

/**
 * Waits until one session of the test database waits on a lock.
 * @returns Once a session waits.
 */
async function lockWaiter(): Promise<void> {
  for (;;) {
    const waiting = await asOwner(database, (open) =>
      sql<{ count: number }>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(open),
    );
    if ((waiting.rows[0]?.count ?? 0) > 0) return;
    await Bun.sleep(10);
  }
}

/**
 * Inserts a member in a transaction held open until `resolveMember` waits on it, then commits.
 * @param held The identity and email the open transaction inserts.
 * @param signingIn The identity that signs in meanwhile.
 * @returns The held row's id and what the sign-in resolved.
 */
async function signInWhileHeld(
  held: { readonly subject: string; readonly email: string },
  signingIn: { readonly subject: string; readonly email: string },
) {
  const outcome = await database.transaction().execute(async (open) => {
    const inserted = await open
      .insertInto('members')
      .values({ identity: held.subject, email: held.email, display_name: held.email })
      .returning('id')
      .executeTakeFirstOrThrow();
    const resolving = resolveMember(database, signingIn, everyone);
    await lockWaiter();
    return { held: memberId.parse(inserted.id), resolving };
  });
  return { held: outcome.held, resolved: await outcome.resolving };
}

/**
 * Lists the identities linked to an email.
 * @param email The email.
 * @returns The identities.
 */
async function identitiesOf(email: string): Promise<readonly string[]> {
  const rows = await database
    .selectFrom('members')
    .select('identity')
    .where('email', '=', email)
    .execute();
  return rows.map((row) => row.identity);
}

describe('resolveMember', () => {
  test('accepts the invitation waiting for a verified email at first sign-in, giving its role once', async () => {
    const email = 'invited@example.com';
    await invite(email);
    const identity = { subject: 'subject-invited', email };
    const first = await resolveMember(database, identity, nobody);
    const again = await resolveMember(database, identity, nobody);
    const audited = await database
      .selectFrom('audit_log')
      .select(['action', 'detail'])
      .where('target', '=', email)
      .execute();
    expect([
      first.ok && first.value.roles.workspace,
      again.ok && again.value.roles.workspace,
      await invitationsOf(email),
      audited,
    ]).toEqual([
      'operator',
      'operator',
      ['accepted'],
      [{ action: 'invitation.accepted', detail: { role: 'operator' } }],
    ]);
  });

  test('never accepts an invitation under another email, nor one that expired', async () => {
    await invite('kept@example.com');
    await invite('late@example.com', -1);
    const other = await resolveMember(
      database,
      { subject: 'subject-other', email: 'other@example.com' },
      nobody,
    );
    const late = await resolveMember(
      database,
      { subject: 'subject-late', email: 'late@example.com' },
      nobody,
    );
    expect([
      other.ok ? 'ok' : other.error.code,
      late.ok ? 'ok' : late.error.code,
      await invitationsOf('kept@example.com'),
      await identitiesOf('late@example.com'),
    ]).toEqual(['error_access_no_role', 'error_access_no_role', ['pending'], []]);
  });

  test('gives a member taken out before the role of a new invitation', async () => {
    const identity = { subject: 'subject-back', email: 'back@example.com' };
    await resolveMember(database, identity, everyone);
    await database
      .updateTable('members')
      .set({ role: 'none' })
      .where('identity', '=', identity.subject)
      .execute();
    await invite(identity.email);
    const back = await resolveMember(database, identity, everyone);
    expect(back.ok && back.value.roles.workspace).toBe('operator');
  });

  test('creates the member on first sign-in, then finds the same one', async () => {
    const identity = { subject: 'subject-first', email: 'first@example.com' };
    const created = await resolveMember(database, identity, everyone);
    const found = await resolveMember(database, identity, everyone);
    expect(created.ok && found.ok && created.value.id === found.value.id).toBe(true);
  });

  test('refuses an email another identity holds, and never relinks it', async () => {
    await resolveMember(database, { subject: 'subject-old', email: 'taken@example.com' }, everyone);
    const second = await resolveMember(
      database,
      {
        subject: 'subject-new',
        email: 'taken@example.com',
      },
      everyone,
    );
    expect([second, await identitiesOf('taken@example.com')]).toMatchObject([
      { ok: false, error: { code: 'error_access_email_taken' } },
      ['subject-old'],
    ]);
  });

  test('follows an email change of the same identity', async () => {
    const before = await resolveMember(
      database,
      {
        subject: 'subject-move',
        email: 'old@example.com',
      },
      everyone,
    );
    const after = await resolveMember(
      database,
      {
        subject: 'subject-move',
        email: 'new@example.com',
      },
      everyone,
    );
    expect([after, await identitiesOf('new@example.com')]).toEqual([before, ['subject-move']]);
  });

  test('refuses an email change onto an email another identity holds', async () => {
    await resolveMember(
      database,
      { subject: 'subject-holder', email: 'held@example.com' },
      everyone,
    );
    await resolveMember(
      database,
      { subject: 'subject-mover', email: 'mover@example.com' },
      everyone,
    );
    const moved = await resolveMember(
      database,
      {
        subject: 'subject-mover',
        email: 'held@example.com',
      },
      everyone,
    );
    expect([moved, await identitiesOf('held@example.com')]).toMatchObject([
      { ok: false, error: { code: 'error_access_email_taken' } },
      ['subject-holder'],
    ]);
  });

  test('finds the member a concurrent first sign-in of the same identity created', async () => {
    const identity = { subject: 'subject-race', email: 'race@example.com' };
    const { held, resolved } = await signInWhileHeld(identity, identity);
    expect(resolved).toMatchObject({ ok: true, value: { id: held } });
  });

  test('refuses a sign-in that loses the email to a concurrent first sign-in', async () => {
    const { resolved } = await signInWhileHeld(
      { subject: 'subject-winner', email: 'contested@example.com' },
      { subject: 'subject-loser', email: 'contested@example.com' },
    );
    expect(resolved).toMatchObject({ ok: false, error: { code: 'error_access_email_taken' } });
  });

  test('gives two parallel first sign-ins of one identity the same member', async () => {
    const identity = { subject: 'subject-parallel', email: 'parallel@example.com' };
    const [first, second] = await Promise.all([
      resolveMember(database, identity, everyone),
      resolveMember(database, identity, everyone),
    ]);
    expect(first.ok && second.ok && first.value.id === second.value.id).toBe(true);
  });
});

describe('resolveMember with a membership gate', () => {
  test('asks the gate to admit a first sign-in as a join, then never asks again', async () => {
    const { gate, asked } = recordingGate(true);
    const identity = { subject: 'subject-joiner', email: 'joiner@example.com' };
    const created = await resolveMember(database, identity, everyone, gate);
    const found = await resolveMember(database, identity, everyone, gate);
    expect([created.ok && found.ok && created.value.id === found.value.id, asked]).toEqual([
      true,
      ['join'],
    ]);
  });

  test('asks the gate to admit the acceptance of an invitation', async () => {
    const { gate, asked } = recordingGate(true);
    const email = 'welcome@example.com';
    await invite(email);
    await resolveMember(database, { subject: 'subject-welcome', email }, nobody, gate);
    expect([asked, await identitiesOf(email), await invitationsOf(email)]).toEqual([
      ['accept_invitation'],
      ['subject-welcome'],
      ['accepted'],
    ]);
  });

  test('a refused join creates no member', async () => {
    const { gate } = recordingGate(false);
    const email = 'outsider@example.com';
    const refused = await resolveMember(
      database,
      { subject: 'subject-outsider', email },
      everyone,
      gate,
    );
    expect([refused, await identitiesOf(email)]).toMatchObject([
      { ok: false, error: { code: 'error_access_refused' } },
      [],
    ]);
  });

  test('a refused acceptance leaves the invitation waiting and writes no member', async () => {
    const { gate } = recordingGate(false);
    const email = 'pending@example.com';
    await invite(email);
    const refused = await resolveMember(
      database,
      { subject: 'subject-pending', email },
      nobody,
      gate,
    );
    expect([refused, await identitiesOf(email), await invitationsOf(email)]).toMatchObject([
      { ok: false, error: { code: 'error_access_refused' } },
      [],
      ['pending'],
    ]);
  });

  test('an active member is not asked again, even by a gate that now refuses', async () => {
    const identity = { subject: 'subject-kept', email: 'kept-member@example.com' };
    const created = await resolveMember(database, identity, everyone);
    const { gate, asked } = recordingGate(false);
    const found = await resolveMember(database, identity, everyone, gate);
    expect([found, asked]).toEqual([created, []]);
  });
});

describe('resolveMember with roles', () => {
  test('refuses an identity edgar.toml gives no role, writes no member, and never asks the gate', async () => {
    const { gate, asked } = recordingGate(true);
    const email = 'roleless@example.com';
    const plain = await resolveMember(database, { subject: 'subject-roleless', email }, nobody);
    const gated = await resolveMember(
      database,
      { subject: 'subject-roleless', email },
      nobody,
      gate,
    );
    expect([plain, gated, asked, await identitiesOf(email)]).toMatchObject([
      { ok: false, error: { code: 'error_access_no_role' } },
      { ok: false, error: { code: 'error_access_no_role' } },
      [],
      [],
    ]);
  });

  test('stores the roles edgar.toml gives at first sign-in, which a later edgar.toml no longer changes', async () => {
    const email = 'seeded@example.com';
    const seed = AccessSection.parse({
      grants: [
        { email, role: 'admin' },
        { email, role: 'operator', project: 'web' },
      ],
    });
    const identity = { subject: 'subject-seeded', email };
    const first = await resolveMember(database, identity, seed);
    const later = await resolveMember(database, identity, nobody);
    const workspace = first.ok ? first.value.roles.workspace : undefined;
    const project = later.ok ? later.value.roles.projects.get(ProjectName.parse('web')) : undefined;
    expect([workspace, later.ok && later.value.roles.workspace, project]).toEqual([
      'admin',
      'admin',
      'operator',
    ]);
  });

  test('reads a role stored after sign-in on the next request', async () => {
    const identity = { subject: 'subject-promoted', email: 'promoted@example.com' };
    await resolveMember(database, identity, everyone);
    await database
      .updateTable('members')
      .set({ role: 'operator' })
      .where('identity', '=', identity.subject)
      .execute();
    const next = await resolveMember(database, identity, everyone);
    expect(next.ok && next.value.roles.workspace).toBe('operator');
  });

  test('refuses a member whose stored role is none, whatever edgar.toml gives', async () => {
    const identity = { subject: 'subject-removed', email: 'removed@example.com' };
    await resolveMember(database, identity, everyone);
    await database
      .updateTable('members')
      .set({ role: 'none' })
      .where('identity', '=', identity.subject)
      .execute();
    const next = await resolveMember(database, identity, everyone);
    expect(next).toMatchObject({ ok: false, error: { code: 'error_access_no_role' } });
  });
});
