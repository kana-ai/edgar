import { afterAll, describe, expect, test } from 'bun:test';
import { err, memberId, ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { auditPage, recordAudit } from '../../src/store/audit';
import { pauseWork, resumeWork } from '../../src/store/pause';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

describe('the audit log', () => {
  test('keeps a pause and its resume, newest first, by the name of who made them and none for the server', async () => {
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
      page.map(({ actor, action, target, detail }) => ({ actor, action, target, detail })),
    ).toEqual([
      { actor: null, action: 'work.resumed', target: 'workspace', detail: {} },
      { actor: 'Ada', action: 'work.paused', target: 'workspace', detail: { reason: 'Deploying' } },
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
});
