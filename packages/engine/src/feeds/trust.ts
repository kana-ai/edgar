import {
  findingAuthor,
  incidentAuthor,
  type FeedComment,
  type FeedItem,
  type Trust,
} from '@edgar/core';
import type { PolledFeed, PollOptions } from './types';

/** A grant of `[access]` as trust reads it: its email, role, the project it is limited to, and the numeric GitHub id. */
export interface TrustGrant {
  readonly email: string;
  readonly role: string;
  readonly project?: string | undefined;
  readonly github_id?: number | undefined;
}

/** What intake decides from: the workspace grants, the project of the feed, the extension its feeder comes from, such as github, the author ids and emails of Edgar's own accounts, whether the feed's incidents count as the team's, and the starts of the author ids whose items the feed's entry counts as the team's. */
export interface TrustRules {
  readonly grants: readonly TrustGrant[];
  readonly project: string;
  readonly kind: string;
  readonly bots: readonly string[];
  readonly teamIncidents?: boolean;
  readonly teamAuthors?: readonly string[] | undefined;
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
  return wrote ? teamEmails(item.author, rules) : [];
}

/**
 * The granted emails of an author on the team, in grant order (GitHub id, then verified email), so the run they asked for records them and uses their own keys: none for an author who is not on the team.
 * @param author The author.
 * @param rules The grants, the project and the feeder's extension.
 * @returns The emails, best first; empty for an author off the team.
 */
export function teamEmails(author: Author, rules: TrustRules): readonly string[] {
  if (authorTrust(author, rules) !== 'team') return [];
  return emailsOf(author, rules).filter((email) => roleOf(email, rules) !== undefined);
}

/**
 * Decides whether an item's author is on the team: a card assigned to Edgar's own account, an incident or alert of a feed whose machine items count as the team's, an author id the feed's entry names by its start, or an author with a grant whose every granted email is an operator or admin in this project; a viewer gets a read-only run.
 * @param item The item.
 * @param rules The grants, the project and the feeder's extension.
 * @returns team or outside.
 */
export function trustOf(
  item: Pick<FeedItem, 'author' | 'assignedToEdgar'>,
  rules: TrustRules,
): Trust {
  if (item.assignedToEdgar === true) return 'team';
  if (rules.teamIncidents === true && machineWritten(item)) return 'team';
  if (rules.teamAuthors?.some((start) => item.author.id.startsWith(start)) === true) return 'team';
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

/** What Edgar recorded of a card it filed: whether it tracks an incident, which a person may hand back to Edgar to work. */
export interface FiledRecord {
  readonly incident: boolean;
}

/**
 * Tells whether a person handed an item to Edgar: the tracker assigned it to Edgar's own account and names who asked, such as whoever assigned it or asked in a comment for Edgar to take it, by an address that is neither the card's author, which is Edgar's account on the mount that filed it, nor one of Edgar's own accounts; a tracker that names the card's creator when nobody handed it over, read through another mount, so names no person.
 * @param item The item.
 * @param rules Edgar's own accounts.
 * @returns True for a card a person handed over.
 */
function handedOver(
  item: Pick<FeedItem, 'assignedToEdgar' | 'requestedBy' | 'author'>,
  rules: TrustRules,
): boolean {
  const email = item.requestedBy?.email?.toLowerCase();
  if (item.assignedToEdgar !== true || email === undefined) return false;
  return email !== item.author.email?.toLowerCase() && !ownAuthor({ id: email, email }, rules);
}

/**
 * Decides what intake does with an item: Edgar's own items, cards it filed and items carrying its lineage marker are dropped, so Edgar never wakes itself; a card filed for an incident that a person handed to Edgar is the one filed card that is taken, as the team's, since it is assigned to Edgar.
 * @param item The item.
 * @param rules The grants, the project and Edgar's own accounts.
 * @param filed What Edgar recorded of the item when it filed it as a card, on any mount; undefined for a card it never filed.
 * @returns team, outside, or dropped.
 */
export function intake(item: FeedItem, rules: TrustRules, filed?: FiledRecord): Intake {
  if (ownAuthor(item.author, rules)) return 'dropped';
  if (filed !== undefined)
    return filed.incident && handedOver(item, rules) ? trustOf(item, rules) : 'dropped';
  if (item.body.includes(lineageMarker)) return 'dropped';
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

/**
 * The trust rules of a feed's project.
 * @param feed The feed whose project, extension and trust setting decide.
 * @param options The grants and Edgar's own accounts, as they stand now.
 * @returns The rules.
 */
export function rulesOf(
  feed: Pick<PolledFeed, 'slug' | 'kind' | 'settings'>,
  options: Pick<PollOptions, 'access'>,
): TrustRules {
  return {
    ...options.access,
    project: feed.slug,
    kind: feed.kind,
    teamIncidents: feed.settings.trust === 'team',
    teamAuthors: feed.settings.team_authors,
  };
}
