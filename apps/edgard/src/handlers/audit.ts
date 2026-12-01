import { ok } from '@edgar/core';
import { z } from 'zod';
import { read, type Database } from '@edgar/database';
import { auditPage, type AuditRecord } from '@edgar/engine';
import type { OutputOf } from '@edgar/contracts';
import type { Handler } from '../http/pipeline';
import { decodeCursor, encodeCursor } from './cursor';

/** What the audit handler needs: the database. */
export interface AuditDependencies {
  readonly database: Database;
}

/**
 * Shapes one entry of the audit log for the API.
 * @param record The entry.
 * @returns The route's entry.
 */
function entryOf(record: AuditRecord): OutputOf<'audit'>['entries'][number] {
  return {
    at: record.at.toISOString(),
    actor: record.actor,
    action: record.action,
    target: record.target,
    detail: z.json().parse(record.detail),
  };
}

/**
 * Builds the handler that lists one page of the audit log, newest first, for Admins; a page one entry longer than asked tells whether another follows.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAudit(dependencies: AuditDependencies): Handler<'audit'> {
  return async (input) => {
    const position = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    if (position !== undefined && !position.ok) return position;
    const after =
      position === undefined ? undefined : { at: position.value.createdAt, id: position.value.id };
    const loaded = await read(dependencies.database, async (reader) => ({
      rows: await auditPage(reader, {
        ...(after === undefined ? {} : { after }),
        limit: input.limit + 1,
      }),
      count: await reader
        .selectFrom('audit_log')
        .select((select) => select.fn.countAll<string>().as('count'))
        .executeTakeFirst(),
    }));
    if (!loaded.ok) return loaded;
    const shown = loaded.value.rows.slice(0, input.limit);
    const last = shown.at(-1);
    const more = loaded.value.rows.length > input.limit && last !== undefined;
    return ok({
      entries: shown.map(entryOf),
      count: Number(loaded.value.count?.count ?? 0),
      nextCursor: more ? encodeCursor({ createdAt: last.at, id: last.id }) : null,
    });
  };
}
