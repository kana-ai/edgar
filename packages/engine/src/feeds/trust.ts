import {
  findingAuthor,
  incidentAuthor,
  type FeedComment,
  type FeedItem,
  type Trust,
} from '@edgar/core';

/** A grant of `[access]` as trust reads it: its email, role, the project it is limited to, and the numeric GitHub id. */
export interface TrustGrant {
  readonly email: string;
  readonly role: string;
  readonly project?: string | undefined;
  readonly github_id?: number | undefined;
}

/** Whose items of a feed start team runs beside the team's own: those a machine wrote, or anyone's. */
export type FeedTrust = 'team' | 'anyone';

/** What intake decides from: the workspace grants, the project of the feed, the extension its feeder comes from, such as github, the author ids and emails of Edgar's own accounts, and the feed's trust when its entry sets one: `team` when the items a machine wrote count as the team's, `anyone` when every item does. */
export interface TrustRules {
  readonly grants: readonly TrustGrant[];
  readonly project: string;
  readonly kind: string;
  readonly bots: readonly string[];
  readonly trust?: FeedTrust | undefined;
}

/** Who wrote an item or a comment: a stable author id, and the verified email when the source shares it. */
type Author = FeedItem['author'];

/** What intake does with an item: start a team run, start a read-only run, or drop it. */
export type Intake = Trust | 'dropped';

/** The start of the hidden marker Edgar's own writes carry; an item whose body holds it never wakes a run. */
export const lineageMarker = '<!-- edgar:';

const numericId = /^[1-9][0-9]{0,15}$/;

const acting: ReadonlySet<string> = new Set(['operator', 'admin']);

/** The starts of the author ids only a machine writes: log incidents and scanner findings, security alerts among them. */
const machineAuthors = [incidentAuthor, findingAuthor] as const;

/**
 * Tells whether a machine wrote an item: a log incident, a security alert or a scanner finding, never a person's card.
 * @param item The item.
 * @returns True for a machine-written item.
 */
export function machineWritten(item: Pick<FeedItem, 'author'>): boolean {
  return machineAuthors.some((start) => item.author.id.startsWith(start));
}

/**
 * The emails an author is known by: on a GitHub feed the email whose grant holds the author's numeric id, then the verified email; never a display name.
 * @param author The author.
 * @param rules The grants and the feeder's extension.
 * @returns The distinct emails, lowercased.
 */
function emailsOf(author: Author, rules: TrustRules): readonly string[] {
  const github =
    rules.kind === 'github' && numericId.test(author.id) ? Number(author.id) : undefined;
  const linked =
    github === undefined
      ? undefined
      : rules.grants.find((grant) => grant.github_id === github)?.email;
  const emails = [linked, author.email?.toLowerCase()];
  return [...new Set(emails.filter((email) => email !== undefined))];
}

/**
 * Reads the role of one email in the project as access does: its project grant, else its workspace grant, else none; an email with no grant at all has no role.
 * @param email The email.
 * @param rules The grants and the project.
 * @returns The role, or undefined when no grant names the email.
 */
function roleOf(email: string, rules: TrustRules): string | undefined {
  const own = rules.grants.filter((grant) => grant.email === email);
  if (own.length === 0) return undefined;
  const held =
    own.find((grant) => grant.project === rules.project) ??
    own.find((grant) => grant.project === undefined);
  return held?.role ?? 'none';
}

/**
 * The granted emails of the person whose request an item is, in grant order (GitHub id, then verified email), so their run can use their own keys: only when the item names a requester who is its author, on GitHub always (its feeder names only the author) and elsewhere when the requester's address is the author's verified one; an address the item merely shows, a requester who did not write the card, and an author who is not on the team (a viewer, or a person with one granted email that only views) count for nobody.
 * @param item The item.
 * @param rules The grants, the project and the feeder's extension.
 * @returns The emails, best first; empty when the requester is nobody the workspace granted.
 */
export function requesterEmails(
  item: Pick<FeedItem, 'author' | 'requestedBy'>,
  rules: TrustRules,
): readonly string[] {
  const asked = item.requestedBy;
  if (asked === undefined) return [];
  const wrote =
    rules.kind === 'github' ||
    (asked.email !== undefined && asked.email.toLowerCase() === item.author.email?.toLowerCase());
  if (!wrote || authorTrust(item.author, rules) !== 'team') return [];
  return emailsOf(item.author, rules).filter((email) => roleOf(email, rules) !== undefined);
}

/**
 * Decides whether an item's author is on the team: a card assigned to Edgar's own account, an incident or alert of a feed whose machine items count as the team's, any item of a feed that trusts anyone, or an author with a grant whose every granted email is an operator or admin in this project; a viewer gets a read-only run.
 * @param item The item.
 * @param rules The grants, the project and the feeder's extension.
 * @returns team or outside.
 */
export function trustOf(
  item: Pick<FeedItem, 'author' | 'assignedToEdgar'>,
  rules: TrustRules,
): Trust {
  if (item.assignedToEdgar === true) return 'team';
  if (rules.trust === 'anyone') return 'team';
  if (rules.trust === 'team' && machineWritten(item)) return 'team';
  return authorTrust(item.author, rules);
}

/**
 * Decides whether an author is on the team: they have a grant, and every granted email of theirs is an operator or admin in this project.
 * @param author The author.
 * @param rules The grants, the project and the feeder's extension.
 * @returns team or outside.
 */
function authorTrust(author: Author, rules: TrustRules): Trust {
  const roles = emailsOf(author, rules).flatMap((email) => roleOf(email, rules) ?? []);
  return roles.length > 0 && roles.every((role) => acting.has(role)) ? 'team' : 'outside';
}

/**
 * Tells whether an author is one of Edgar's own accounts, by author id or email.
 * @param author The author.
 * @param rules Edgar's own accounts.
 * @returns True for Edgar's own writing.
 */
function ownAuthor(author: Author, rules: TrustRules): boolean {
  const own = new Set(rules.bots.map((bot) => bot.toLowerCase()));
  const email = author.email?.toLowerCase();
  return own.has(author.id.toLowerCase()) || (email !== undefined && own.has(email));
}

/**
 * Decides what intake does with an item: Edgar's own items and items carrying its lineage marker are dropped, so Edgar never wakes itself.
 * @param item The item.
 * @param rules The grants, the project and Edgar's own accounts.
 * @returns team, outside, or dropped.
 */
export function intake(item: FeedItem, rules: TrustRules): Intake {
  if (ownAuthor(item.author, rules) || item.body.includes(lineageMarker)) return 'dropped';
  return trustOf(item, rules);
}

/**
 * Decides what intake does with a comment: Edgar's own comments, by author or lineage marker, are dropped; anyone else is team or outside by the same grant check as an item's author, with no card assignment or incident shortcut.
 * @param comment The comment.
 * @param rules The grants, the project and Edgar's own accounts.
 * @returns team, outside, or dropped.
 */
export function commentIntake(comment: FeedComment, rules: TrustRules): Intake {
  if (ownAuthor(comment.author, rules) || comment.body.includes(lineageMarker)) return 'dropped';
  return authorTrust(comment.author, rules);
}
