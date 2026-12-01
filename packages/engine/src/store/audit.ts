import type { MemberId } from '@edgar/core';
import { jsonb, type Database, type DatabaseTransaction, type JsonValue } from '@edgar/database';

/** One change for the audit log: who made it, or null for the server's own command line; what was done, as `<subject>.<verb>` such as `work.paused`; what it was done to; and what else a reader needs, such as a reason. */
export interface AuditEntry {
  readonly actor: MemberId | null;
  readonly action: string;
  readonly target: string;
  readonly detail: Readonly<Record<string, JsonValue>>;
}

/** What an entry changed, as the log is filtered by: a setting, a member, an invitation or a workspace key. */
export type AuditKind = 'setting' | 'member' | 'invitation' | 'key';

/** The subject of an action, the part before its dot, that the log knows a kind for. */
type AuditSubject = 'setting' | 'work' | 'feed' | 'member' | 'invitation' | 'key';

/** The kind of each subject; pausing new work or a feeder changes a setting. */
const kindOfSubject = {
  setting: 'setting',
  work: 'setting',
  feed: 'setting',
  member: 'member',
  invitation: 'invitation',
  key: 'key',
} as const satisfies Record<AuditSubject, AuditKind>;

/** Which entries a page or a count keeps: those made by the member with one email, of one kind, and at or after a time; a filter left out keeps every entry. */
export interface AuditFilter {
  readonly person?: string | undefined;
  readonly kind?: AuditKind | undefined;
  readonly since?: Date | undefined;
}

/** One kept entry of the audit log, with when it was written, who wrote it by name or email and by email alone, and its kind, null for an action of a subject the log does not know. */
export interface AuditRecord {
  readonly id: string;
  readonly at: Date;
  readonly actor: string | null;
  readonly actorEmail: string | null;
  readonly action: string;
  readonly kind: AuditKind | null;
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
 * Tells whether a subject is one the log knows a kind for.
 * @param subject The part of an action before its dot.
 * @returns True for a known subject.
 */
function isSubject(subject: string): subject is AuditSubject {
  return Object.hasOwn(kindOfSubject, subject);
}

/**
 * Finds the kind of an action from its subject.
 * @param action The action, such as `work.paused`.
 * @returns The kind, or null for a subject the log does not know.
 */
function kindOf(action: string): AuditKind | null {
  const [subject = ''] = action.split('.');
  return isSubject(subject) ? kindOfSubject[subject] : null;
}

/**
 * Selects the entries a filter keeps, each with the member who made it.
 * @param reader The typed database.
 * @param filter The filter.
 * @returns The query, to page or count.
 */
function matching(reader: Database, filter: AuditFilter) {
  const { person, kind, since } = filter;
  const subjects = Object.keys(kindOfSubject).filter(
    (subject) => isSubject(subject) && kindOfSubject[subject] === kind,
  );
  return reader
    .selectFrom('audit_log')
    .leftJoin('members', 'members.id', 'audit_log.actor')
    .where((where) =>
      where.and([
        ...(person === undefined ? [] : [where('members.email', '=', person)]),
        ...(kind === undefined
          ? []
          : [
              where.or(
                subjects.map((subject) => where('audit_log.action', 'like', `${subject}.%`)),
              ),
            ]),
        ...(since === undefined ? [] : [where('audit_log.at', '>=', since)]),
      ]),
    );
}

/**
 * Counts the entries of the audit log a filter keeps.
 * @param reader The typed database.
 * @param filter The filter.
 * @returns How many entries it keeps.
 */
export async function auditCount(reader: Database, filter: AuditFilter): Promise<number> {
  const row = await matching(reader, filter)
    .select((select) => select.fn.countAll<string>().as('count'))
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

/**
 * Reads a page of the audit log a filter keeps, newest first, after a place a page before ended at, skipping some entries after it.
 * @param reader The typed database.
 * @param page Where the page starts, none for the newest entry, how many entries to skip, how many it holds, and the filter.
 * @returns The entries, each actor by the name they gave, else their email, and by email, null for the server.
 */
export async function auditPage(
  reader: Database,
  page: {
    readonly after?: { readonly at: Date; readonly id: string };
    readonly offset?: number | undefined;
    readonly limit: number;
    readonly filter?: AuditFilter;
  },
): Promise<readonly AuditRecord[]> {
  const all = matching(reader, page.filter ?? {})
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
    .offset(page.offset ?? 0)
    .limit(page.limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.name ?? row.email,
    actorEmail: row.email,
    action: row.action,
    kind: kindOf(row.action),
    target: row.target,
    detail: row.detail,
  }));
}
