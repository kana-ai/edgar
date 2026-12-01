import type { MemberId } from '@edgar/core';
import { jsonb, type Database, type DatabaseTransaction, type JsonValue } from '@edgar/database';

/** One change for the audit log: who made it, or null for the server's own command line; what was done, as `<subject>.<verb>` such as `work.paused`; what it was done to; and what else a reader needs, such as a reason. */
export interface AuditEntry {
  readonly actor: MemberId | null;
  readonly action: string;
  readonly target: string;
  readonly detail: Readonly<Record<string, JsonValue>>;
}

/** One kept entry of the audit log, with when it was written and who wrote it by name or email. */
export interface AuditRecord {
  readonly id: string;
  readonly at: Date;
  readonly actor: string | null;
  readonly action: string;
  readonly target: string;
  readonly detail: JsonValue;
}

/**
 * Writes a change to the audit log in the transaction that makes it, so the entry is kept exactly when the change is.
 * @param open The change's transaction.
 * @param entry Who did what to what.
 * @returns Once written.
 */
export async function recordAudit(open: DatabaseTransaction, entry: AuditEntry): Promise<void> {
  await open
    .insertInto('audit_log')
    .values({
      actor: entry.actor,
      action: entry.action,
      target: entry.target,
      detail: jsonb(entry.detail),
    })
    .execute();
}

/**
 * Reads a page of the audit log, newest first, after a place a page before ended at.
 * @param reader The typed database.
 * @param page Where the page starts, none for the newest entry, and how many entries it holds.
 * @returns The entries, each actor by the name they gave, else their email, null for the server.
 */
export async function auditPage(
  reader: Database,
  page: { readonly after?: { readonly at: Date; readonly id: string }; readonly limit: number },
): Promise<readonly AuditRecord[]> {
  const all = reader
    .selectFrom('audit_log')
    .leftJoin('members', 'members.id', 'audit_log.actor')
    .select([
      'audit_log.id',
      'audit_log.at',
      'audit_log.action',
      'audit_log.target',
      'audit_log.detail',
    ])
    .select(['members.name', 'members.email']);
  const after = page.after;
  const paged =
    after === undefined
      ? all
      : all.where((where) =>
          where.or([
            where('audit_log.at', '<', after.at),
            where.and([where('audit_log.at', '=', after.at), where('audit_log.id', '<', after.id)]),
          ]),
        );
  const rows = await paged
    .orderBy('audit_log.at', 'desc')
    .orderBy('audit_log.id', 'desc')
    .limit(page.limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.name ?? row.email,
    action: row.action,
    target: row.target,
    detail: row.detail,
  }));
}
