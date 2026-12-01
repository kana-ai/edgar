import { afterAll, describe, expect, test } from 'bun:test';
import { err, memberId, ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { auditCount, auditPage, recordAudit } from '../../src/store/audit';
import { pauseWork, resumeWork } from '../../src/store/pause';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

describe('the audit log', () => {
  test('keeps a pause and its resume, newest first, by the name and email of who made them and none for the server', async () => {
    const row = await fresh.database
      .insertInto('members')
      .values({
        identity: 'ada',
        email: 'ada@example.com',
        display_name: 'ada@example.com',
        name: 'Ada',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ada = memberId.parse(row.id);
    await transaction(fresh.database, (open) => pauseWork(open, ada, 'Deploying'));
    await transaction(fresh.database, (open) => resumeWork(open, null));
    const page = (await auditPage(fresh.database, { limit: 200 })).filter(
      (entry) => entry.target === 'workspace',
    );
    expect(
      page.map(({ actor, actorEmail, action, kind, target, detail }) => ({
        actor,
        actorEmail,
        action,
        kind,
        target,
        detail,
      })),
    ).toEqual([
      {
        actor: null,
        actorEmail: null,
        action: 'work.resumed',
        kind: 'setting',
        target: 'workspace',
        detail: {},
      },
      {
        actor: 'Ada',
        actorEmail: 'ada@example.com',
        action: 'work.paused',
        kind: 'setting',
        target: 'workspace',
        detail: { reason: 'Deploying' },
      },
    ]);
  });

  test('keeps nothing of a change whose transaction rolls back', async () => {
    const before = (await auditPage(fresh.database, { limit: 200 })).length;
    await transaction(fresh.database, async (open) => {
      await recordAudit(open, {
        actor: null,
        action: 'work.paused',
        target: 'workspace',
        detail: {},
      });
      return err('rolled back');
    });
    expect((await auditPage(fresh.database, { limit: 200 })).length).toBe(before);
  });

  test('pages after the last entry a page showed, with none repeated or skipped', async () => {
    await transaction(fresh.database, async (open) => {
      for (const target of ['a', 'b', 'c', 'd'])
        await recordAudit(open, { actor: null, action: 'test.done', target, detail: {} });
      return ok(undefined);
    });
    const all = await auditPage(fresh.database, { limit: 200 });
    const first = await auditPage(fresh.database, { limit: 2 });
    const last = first.at(-1);
    if (last === undefined) throw new Error('the first page is empty');
    const second = await auditPage(fresh.database, {
      after: { at: last.at, id: last.id },
      limit: 2,
    });
    expect([...first, ...second].map((entry) => entry.id)).toEqual(
      all.slice(0, 4).map((entry) => entry.id),
    );
  });

  test('keeps only the entries of one member, of one kind and since a time, and counts what it keeps', async () => {
    const row = await fresh.database
      .insertInto('members')
      .values({ identity: 'bo', email: 'bo@example.com', display_name: 'Bo', name: 'Bo' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const bo = memberId.parse(row.id);
    await transaction(fresh.database, async (open) => {
      await recordAudit(open, { actor: bo, action: 'key.tested', target: 'K', detail: {} });
      await recordAudit(open, { actor: bo, action: 'setting.changed', target: 'a.b', detail: {} });
      await recordAudit(open, { actor: null, action: 'key.tested', target: 'L', detail: {} });
      await recordAudit(open, { actor: bo, action: 'keys.odd', target: 'M', detail: {} });
      return ok(undefined);
    });
    const filter = { person: 'bo@example.com', kind: 'key' } as const;
    const kept = await auditPage(fresh.database, { limit: 200, filter });
    expect([kept.map((entry) => entry.target), await auditCount(fresh.database, filter)]).toEqual([
      ['K'],
      1,
    ]);
    const all = await auditPage(fresh.database, { limit: 200 });
    const odd = all.find((entry) => entry.target === 'M');
    expect(odd?.kind).toBeNull();
    const later = { since: new Date(Date.now() + 60_000) };
    expect(await auditCount(fresh.database, later)).toBe(0);
    const skipped = await auditPage(fresh.database, {
      limit: 1,
      offset: 1,
      filter: { person: 'bo@example.com' },
    });
    expect(skipped.map((entry) => entry.target)).toEqual(['a.b']);
  });
});
