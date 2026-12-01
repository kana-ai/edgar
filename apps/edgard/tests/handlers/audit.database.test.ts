import { routes } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { recordAudit } from '@edgar/engine';
import { afterAll, describe, expect, test } from 'bun:test';
import { createAudit } from '../../src/handlers/audit';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const access = {
  default_role: 'none',
  grants: [{ email: 'amy@example.com', role: 'admin' }],
} satisfies Parameters<typeof contextOf>[1];

await transaction(database, async (open) => {
  for (const target of ['first', 'second', 'third'])
    await recordAudit(open, {
      actor: null,
      action: 'work.paused',
      target,
      detail: { reason: target },
    });
  await recordAudit(open, {
    actor: null,
    action: 'key.tested',
    target: 'OPENAI_API_KEY',
    detail: { result: 'works' },
  });
  return ok(undefined);
});

const audit = createAudit({ database });

describe('the audit route', () => {
  test('lists the log newest first, a page at a time, with every entry once and the count of all', async () => {
    const context = await contextOf('amy@example.com', access);
    const first = await audit({ limit: 2, kind: 'setting' }, context);
    if (!first.ok) throw new Error(`the audit failed: ${first.error.code}`);
    const page = routes.audit.output.parse(first.value);
    expect(page.count).toBe(3);
    expect(page.nextCursor).not.toBeNull();
    const rest = await audit({ limit: 2, kind: 'setting', cursor: page.nextCursor ?? '' }, context);
    if (!rest.ok) throw new Error(`the audit failed: ${rest.error.code}`);
    const next = routes.audit.output.parse(rest.value);
    expect(next.nextCursor).toBeNull();
    expect([...page.entries, ...next.entries].map((entry) => entry.detail)).toEqual([
      { reason: 'third' },
      { reason: 'second' },
      { reason: 'first' },
    ]);
  });

  test('keeps one kind, entries since a time, skips by offset, and counts only what the filters keep', async () => {
    const context = await contextOf('amy@example.com', access);
    const answers = await Promise.all([
      audit({ limit: 10, kind: 'key' }, context),
      audit({ limit: 10, since: new Date(Date.now() + 60_000).toISOString() }, context),
      audit({ limit: 1, kind: 'setting', offset: 1 }, context),
      audit({ limit: 10, person: 'nobody@example.com' }, context),
    ]);
    const pages = answers.map((answer) => {
      if (!answer.ok) throw new Error(`the audit failed: ${answer.error.code}`);
      return routes.audit.output.parse(answer.value);
    });
    expect(
      pages.map((page) => [page.count, page.entries.map((entry) => [entry.kind, entry.target])]),
    ).toEqual([
      [1, [['key', 'OPENAI_API_KEY']]],
      [0, []],
      [3, [['setting', 'second']]],
      [0, []],
    ]);
  });

  test('refuses a cursor no page gave', async () => {
    const answer = await audit(
      { limit: 2, cursor: 'nope' },
      await contextOf('amy@example.com', access),
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_cursor_invalid' } });
  });
});
