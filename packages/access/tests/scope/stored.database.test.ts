import { AccessSection } from '@edgar/configuration';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { rolesOf } from '../../src/scope/grants';
import { storedAccess } from '../../src/scope/stored';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Inserts an active member with a stored workspace role.
 * @param email The member's email.
 * @param role The stored role, or null for one edgar.toml has not seeded yet.
 * @returns The member's id.
 */
async function member(email: string, role: 'none' | 'operator' | 'admin' | null): Promise<string> {
  const row = await database
    .insertInto('members')
    .values({ identity: `subject-${email}`, email, display_name: email, role })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

describe('storedAccess', () => {
  test('gives a stored member exactly their stored roles and keeps the GitHub id edgar.toml links', async () => {
    const id = await member('stored@example.com', 'operator');
    await database
      .insertInto('member_grants')
      .values({ member_id: id, project: 'api', role: 'admin' })
      .execute();
    const access = AccessSection.parse({
      default_role: 'viewer',
      grants: [
        { email: 'stored@example.com', role: 'viewer', github_id: 7 },
        { email: 'stored@example.com', role: 'none', project: 'web' },
      ],
    });
    const now = await storedAccess(database, access);
    const roles = rolesOf(now, 'stored@example.com');
    expect({
      workspace: roles.workspace,
      projects: Object.fromEntries(roles.projects),
      linked: now.grants.some((grant) => grant.github_id === 7),
    }).toEqual({ workspace: 'operator', projects: { api: 'admin' }, linked: true });
  });

  test('keeps edgar.toml for members not seeded yet and for emails with no member', async () => {
    await member('unseeded@example.com', null);
    const access = AccessSection.parse({
      grants: [
        { email: 'unseeded@example.com', role: 'admin' },
        { email: 'invited@example.com', role: 'operator' },
      ],
    });
    const now = await storedAccess(database, access);
    expect([
      rolesOf(now, 'unseeded@example.com').workspace,
      rolesOf(now, 'invited@example.com').workspace,
    ]).toEqual(['admin', 'operator']);
  });

  test('a stored none outranks the default role', async () => {
    await member('gone@example.com', 'none');
    const now = await storedAccess(database, AccessSection.parse({ default_role: 'viewer' }));
    expect(rolesOf(now, 'gone@example.com').workspace).toBe('none');
  });
});
