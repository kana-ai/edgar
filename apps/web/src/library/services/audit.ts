import type { InputOf, OutputOf } from '@edgar/contracts';
import type { AuditData, AuditQuery, AuditRow, AuditSince, Member } from '@edgar/ui/screens';
import { BUDGET_KEYS } from '@edgar/ui/screens';
import { z } from 'zod';
import { clockOf, startedOf } from '#web/library/rules/format';

/** One entry as the audit route answers it. */
type Entry = OutputOf<'audit'>['entries'][number];

/** The first page Audit log opens on: the last 30 days, ten changes. */
export const firstAudit = { since: 'month', page: 1, size: 10 } as const satisfies AuditQuery;

const sinceDays = { day: 1, week: 7, month: 30, quarter: 90 } as const satisfies Record<
  AuditSince,
  number
>;

const dayMs = 86_400_000;

/** A role as the log keeps it; none is what a member held once taken out. */
const Role = z.enum(['none', 'viewer', 'operator', 'admin']);

const roles = {
  none: 'No access',
  viewer: 'Viewer',
  operator: 'Operator',
  admin: 'Admin',
} as const satisfies Record<z.output<typeof Role>, string>;

/** The actions this page words; any other is shown with a plain sentence from its target. */
const Known = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('setting.changed'),
    target: z.string(),
    detail: z.object({ before: z.string().nullable(), after: z.string().nullable() }),
  }),
  z.object({ action: z.literal('work.paused'), detail: z.object({ reason: z.string() }) }),
  z.object({ action: z.literal('work.resumed') }),
  z.object({
    action: z.literal('key.tested'),
    target: z.string(),
    detail: z.object({ result: z.enum(['works', 'limited', 'refused']) }),
  }),
  z.object({
    action: z.literal('member.role_changed'),
    target: z.string(),
    detail: z.object({ before: Role, after: Role }),
  }),
  z.object({
    action: z.literal('member.removed'),
    target: z.string(),
    actorEmail: z.string().nullable(),
    detail: z.object({ role: Role }),
  }),
  z.object({
    action: z.literal('invitation.created'),
    target: z.string(),
    detail: z.object({ role: Role }),
  }),
  z.object({ action: z.literal('invitation.revoked'), target: z.string() }),
  z.object({
    action: z.literal('invitation.accepted'),
    target: z.string(),
    detail: z.object({ role: Role }),
  }),
]);

/** The sentence of each setting Settings changes by name; any other key reads "Changed <key>". */
const settingSentences = new Map<string, string>([
  [BUDGET_KEYS.daily, 'Changed the daily budget'],
  [BUDGET_KEYS.monthly, 'Changed the monthly budget'],
  [BUDGET_KEYS.perRun, 'Changed the per-run budget'],
  ['workspace.name', 'Changed the workspace name'],
  ['workspace.title', 'Changed the workspace title'],
]);

const results = { works: 'Works', limited: 'Limited', refused: 'Refused' } as const;

/** What a row says: its sentence, its muted line, and what its open line shows. */
type Said = Pick<AuditRow, 'change' | 'line'> & { readonly detail: AuditRow['detail'] };

/**
 * Words a setting that changed from one value to another.
 * @param key The dotted key.
 * @param before The value before, as text.
 * @param after The value after, as text.
 * @param change The sentence.
 * @returns What the row says.
 */
function changed(key: string, before: string, after: string, change: string): Said {
  return {
    change,
    line: `${key} · ${before} → ${after}`,
    detail: {
      key,
      lines: [
        ['before', before],
        ['after', after],
      ],
    },
  };
}

/**
 * Words a change to one person with one role, such as an invitation or a removal.
 * @param change The sentence.
 * @param email Whom it changed.
 * @param line The role as the muted line says it.
 * @param role The role.
 * @returns What the row says.
 */
function withRole(change: string, email: string, line: string, role: string): Said {
  return { change, line, detail: { key: email, lines: [['role', role]] } };
}

/**
 * Words one entry: a known action as a plain sentence, and any other with its target and action.
 * @param entry The entry.
 * @param named The name of the member with an email, else the email.
 * @returns What the row says.
 */
function saidOf(entry: Entry, named: (email: string) => string): Said {
  const known = Known.safeParse(entry);
  if (!known.success) {
    const { target, action } = entry;
    return { change: `Changed ${target}`, line: action, detail: { key: target, lines: [] } };
  }
  const said = known.data;
  switch (said.action) {
    case 'setting.changed': {
      const { target, detail } = said;
      const sentence = settingSentences.get(target) ?? `Changed ${target}`;
      return changed(target, detail.before ?? 'unset', detail.after ?? 'unset', sentence);
    }
    case 'work.paused': {
      const paused = changed('pause.enabled', 'off', 'on', 'Paused new work');
      const lines = [...paused.detail.lines, ['reason', said.detail.reason] as const];
      return { ...paused, detail: { ...paused.detail, lines } };
    }
    case 'work.resumed':
      return changed('pause.enabled', 'on', 'off', 'Resumed new work');
    case 'key.tested': {
      const result = results[said.detail.result];
      return {
        change: 'Tested a workspace key',
        line: `${said.target} · ${result}`,
        detail: { key: said.target, lines: [['result', result]] },
      };
    }
    case 'member.role_changed': {
      const [before, after] = [roles[said.detail.before], roles[said.detail.after]];
      return {
        ...changed(said.target, before, after, `Changed the role of ${named(said.target)}`),
        line: `${before} → ${after}`,
      };
    }
    case 'member.removed': {
      const role = roles[said.detail.role];
      const change =
        said.actorEmail === said.target ? 'Left the workspace' : `Removed ${named(said.target)}`;
      return withRole(change, said.target, `was ${role}`, role);
    }
    case 'invitation.created': {
      const role = roles[said.detail.role];
      return withRole(`Invited ${named(said.target)}`, said.target, `as ${role}`, role);
    }
    case 'invitation.revoked':
      return {
        change: `Revoked the invitation for ${named(said.target)}`,
        detail: { key: said.target, lines: [] },
      };
    case 'invitation.accepted': {
      const role = roles[said.detail.role];
      return withRole('Accepted the invitation', said.target, `as ${role}`, role);
    }
    default:
      said satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Writes when a change was made, as the log reads it.
 * @param at An ISO time.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns "Today 14:02", "Yesterday 18:31", "Nov 28 17:02".
 */
function whenOf(at: string, now: Date, zone: string): string {
  const [day, clock] = [startedOf(at, now, zone), clockOf(at, zone)];
  return day === clock ? `Today ${clock}` : `${day} ${clock}`;
}

/**
 * Builds the audit route's input for a query: its filters, and the page as an offset.
 * @param query The filters and page.
 * @param now The moment the reach of the date is counted back from.
 * @returns The input.
 */
export function auditInputOf(query: AuditQuery, now: Date): InputOf<'audit'> {
  const { person, kind, since } = query;
  return {
    limit: query.size,
    offset: (query.page - 1) * query.size,
    ...(person === undefined ? {} : { person }),
    ...(kind === undefined ? {} : { kind }),
    ...(since === undefined
      ? {}
      : { since: new Date(now.getTime() - sinceDays[since] * dayMs).toISOString() }),
  };
}

/**
 * Lists the members the Person filter offers, by the email the route filters on.
 * @param members The members.
 * @returns The options.
 */
export function peopleOf(members: readonly Member[]): AuditData['people'] {
  return members.map((member) => ({ value: member.email, label: member.name }));
}

/**
 * Maps a page of the audit route onto Audit log: each change in a plain sentence that names a member by name, who made it, the server's own command line as the edgar CLI, and when.
 * shortcut: the route does not say whether a member's change came from the web or the CLI, so the open row says who made it, not from where; name the place once the request carries it.
 * @param page The route's page.
 * @param query The filters and page it answers.
 * @param people The members the Person filter offers, whose names the sentences use.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns What Audit log shows.
 */
export function auditOf(
  page: OutputOf<'audit'>,
  query: AuditQuery,
  people: AuditData['people'],
  now: Date,
  zone: string,
): AuditData {
  const names = new Map(people.map((person) => [person.value, person.label]));
  const named = (email: string) => names.get(email) ?? email;
  const rows = page.entries.map((entry, index): AuditRow => {
    const said = saidOf(entry, named);
    const who = entry.actor ?? 'edgar CLI';
    const by = entry.actor === null ? (['from', 'edgar CLI'] as const) : (['by', who] as const);
    return {
      id: `${entry.at}-${index}`,
      when: whenOf(entry.at, now, zone),
      who,
      ...said,
      ...(entry.kind === null ? {} : { kind: entry.kind }),
      detail: { ...said.detail, lines: [...said.detail.lines, by] },
    };
  });
  return { rows, count: page.count, query, people };
}
