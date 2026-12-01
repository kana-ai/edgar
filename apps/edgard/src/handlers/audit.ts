import { ok, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import { read, transaction, type Database } from '@edgar/database';
import {
  auditCount,
  auditPage,
  recordAudit,
  type AuditEntry,
  type AuditRecord,
} from '@edgar/engine';
import type { OutputOf } from '@edgar/contracts';
import type { Handler } from '../http/pipeline';
import { decodeCursor, encodeCursor } from './cursor';

/** What the audit handler needs: the database. */
export interface AuditDependencies {
  readonly database: Database;
}

/** Keeps entries of the audit log together: all of them, or none. */
export type KeepAudit = (entries: readonly AuditEntry[]) => Promise<Result<void, Problem>>;

/** What a handler that writes to the audit log needs: the keeper. */
export interface AuditKeeping {
  readonly keepAudit: KeepAudit;
}

/**
 * Builds the keeper that writes entries of the audit log in one transaction, for a change that is made outside the database.
 * @param database The database.
 * @returns The keeper.
 */
export function auditKeeper(database: Database): KeepAudit {
  return (entries) =>
    transaction(database, async (open) => {
      for (const entry of entries) await recordAudit(open, entry);
      return ok(undefined);
    });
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
    actorEmail: record.actorEmail,
    action: record.action,
    kind: record.kind,
    target: record.target,
    detail: z.json().parse(record.detail),
  };
}

/**
 * Builds the handler that lists one page of the audit log, newest first, for Admins, kept to one member's changes, one kind and a time on when asked; a page one entry longer than asked tells whether another follows, and the count covers every entry the filters keep.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAudit(dependencies: AuditDependencies): Handler<'audit'> {
  return async (input) => {
    const position = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    if (position !== undefined && !position.ok) return position;
    const after =
      position === undefined ? undefined : { at: position.value.createdAt, id: position.value.id };
    const filter = {
      person: input.person,
      kind: input.kind,
      since: input.since === undefined ? undefined : new Date(input.since),
    };
    const loaded = await read(dependencies.database, async (reader) => ({
      rows: await auditPage(reader, {
        ...(after === undefined ? {} : { after }),
        offset: input.offset,
        limit: input.limit + 1,
        filter,
      }),
      count: await auditCount(reader, filter),
    }));
    if (!loaded.ok) return loaded;
    const shown = loaded.value.rows.slice(0, input.limit);
    const last = shown.at(-1);
    const more = loaded.value.rows.length > input.limit && last !== undefined;
    return ok({
      entries: shown.map(entryOf),
      count: loaded.value.count,
      nextCursor: more ? encodeCursor({ createdAt: last.at, id: last.id }) : null,
    });
  };
}
