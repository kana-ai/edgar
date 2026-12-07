import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import { branded, type Brand } from '../ids/brand';
import { fromThrowing } from '../result/capture';
import type { Result } from '../result/value';
import { untrusted, type UntrustedText } from './fence';
import type { NoticePerson } from './notifier';

/** The id of an item upstream, such as a Linear issue id or `owner/repo#123`. */
export type UpstreamId = Brand<string, 'UpstreamId'>;

/** Parses an upstream id. */
export const upstreamId = branded(z.string().min(1).max(300), 'UpstreamId');

/** Where a feed resumes; opaque to the engine, written and read only by the extension that made it. */
export type FeedPosition = Brand<string, 'FeedPosition'>;

/** Parses a feed position: at most 16 KiB of text, the bound the database keeps. */
export const feedPosition = branded(z.string().min(1).max(16_384), 'FeedPosition');

/**
 * Reads a saved feed position with the schema of the extension that wrote it; a position it cannot read starts the feed over as a fresh one does.
 * @param schema The extension's position schema.
 * @param position The saved position; null for a fresh feed.
 * @param fresh Where a fresh feed starts.
 * @returns The parsed position, or `fresh` when there is none, it is not JSON or the schema refuses it.
 */
export function savedPosition<T>(schema: z.ZodType<T>, position: FeedPosition | null, fresh: T): T {
  if (position === null) return fresh;
  const json = fromThrowing(
    (): unknown => JSON.parse(position),
    () => undefined,
  );
  const parsed = schema.safeParse(json.ok ? json.value : undefined);
  return parsed.success ? parsed.data : fresh;
}

/** Whether an author is a member of the team or someone outside it, decided from a stable author id. */
export type Trust = 'team' | 'outside';

/** How soon a card wants work: an `urgent` card is claimed first and a `low` one last; an item without one is `normal`. */
export type Priority = 'urgent' | 'high' | 'normal' | 'low';

/**
 * One item a feeder read: a card or an issue, with its text kept untrusted; `key` is the short id people know it by, such as ENG-412, when the tracker's own id is not one; `assignedToEdgar` is set when the tracker assigned it to Edgar's own account, and `assigneeEmail` names the person it is assigned to otherwise, when the tracker tells, `requestedBy` is the person whose request it is, when a person asked for it, such as the card's author, or whoever asked in chat for a card Edgar filed itself, so what Edgar posts about it says it was done on their behalf; `batch` names the kind of finding it is, such as `dependencies`, when one change may fix it together with others of the same kind; and a sighting, such as a log incident seen again, says when it was last seen (`seenAt`, an ISO 8601 time), when first (`firstSeenAt`) and how many times (`seenCount`), on which build (`seenCommit`, a full commit id) and in which environment, so intake can tell whether an earlier fix held; `commit` is the commit id of the build that wrote it, full or at least 7 hex digits, so routing can ask each project's forge which repository holds it; `fingerprint` names what stays the same across sightings of one problem, such as a log incident's kind, so a sighting under a new upstream id is still matched to the run that fixed it; `findings` are the stable keys of the findings a scanner item holds, such as a Dependabot alert's repository, advisory and manifest, so a newer record of findings a person closed upstream is closed again instead of starting a run; `targets` name what one change fixes, each made by `fixTarget` from a repository or image, an ecosystem and a package, all of them or none, so a finding whose every target a waiting batch of its feed already fixes rides that batch whatever its kind, and triage sees what the project's other runs fix. `fixable` says whether a fixed version exists for what a scanner finding names, true or false when the scanner tells and absent when it does not,, so Edgar never closes a finding that has a fix; and `places` are the repository paths the finding names, such as a manifest or a source file, so a close Edgar decides must quote code in one of them. `comments` are the card's newest comments, newest first, and `links` its attachment and linked-card links its body does not already hold; an item with neither carries none. `priority` is how soon the tracker says the card wants work; an item without one is normal. `owner` is the person the card belongs to in its tracker: its assignee, or its creator when nobody else is assigned. `request` names what asked for the item's run, such as a pull request's head commit or the comment that mentioned Edgar: once the card's newest run has ended, a new request starts its next run and the same one starts nothing, and a version with a new request waits, unstored, while that run is still going, so the feeder offers it again later; an item without one runs again by its text, state and assignee instead. `handedAt` is when a person or another account last handed the card to Edgar's own account, an ISO 8601 time, left out when nobody did or the tracker does not tell, and a hand-over Edgar made itself never counts: on an item with no `request`, which wins, a hand-over after the card's newest run ended starts its next run while the card is still assigned to Edgar, so taking a card and handing it back, or handing it over again after its run was stopped, works without editing it. `branch` is the branch a pull request's change is on, when the item is one; it is read only to find a card the item names.
 * shortcut: a feeder that sets `request` must list the item again on later polls, with no cursor past it, because a version skipped while a run moves is not stored; store the skipped version once a feeder cannot list an item again.
 */
export interface FeedItem {
  readonly upstreamId: UpstreamId;
  readonly key?: string;
  readonly version: string;
  readonly author: { readonly id: string; readonly email: string | undefined };
  readonly title: UntrustedText;
  readonly body: UntrustedText;
  readonly labels: readonly string[];
  readonly url: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly assignedToEdgar?: boolean;
  readonly assigneeEmail?: string;
  readonly requestedBy?: NoticePerson;
  readonly batch?: string;
  readonly seenAt?: string;
  readonly firstSeenAt?: string;
  readonly seenCount?: number;
  readonly seenCommit?: string;
  readonly commit?: string;
  readonly environment?: string;
  readonly fingerprint?: string;
  readonly findings?: readonly string[];
  readonly targets?: readonly string[];
  readonly fixable?: boolean;
  readonly places?: readonly string[];
  readonly comments?: readonly UntrustedText[];
  readonly links?: readonly string[];
  readonly priority?: Priority;
  readonly owner?: TicketOwner;
  readonly request?: string;
  readonly handedAt?: string;
  readonly branch?: string;
}

/** The person a card belongs to in its tracker, by name, and whether they are its assignee or its creator. */
export interface TicketOwner {
  readonly name: string;
  readonly role: 'assignee' | 'creator';
}

/** The most comments a feed item carries. */
export const commentLimit = 50;

/** The most characters of one comment a feed item keeps. */
export const commentCharacters = 2000;

/**
 * Builds the context a feeder adds to a card: its newest comments, each clipped, and the links its body does not already hold, once each.
 * @param body The card's body.
 * @param comments The card's comments, newest first.
 * @param links The card's attachment and linked-card links.
 * @returns The `comments` and `links` of the feed item, each left out when empty.
 */
export function cardContext(
  body: string,
  comments: readonly string[],
  links: readonly string[],
): Pick<FeedItem, 'comments' | 'links'> {
  const clipped = comments
    .slice(0, commentLimit)
    .map((text) => untrusted(Array.from(text).slice(0, commentCharacters).join('')));
  const unseen = [...new Set(links)].filter((link) => !body.includes(link)).slice(0, commentLimit);
  return {
    ...(clipped.length === 0 ? {} : { comments: clipped }),
    ...(unseen.length === 0 ? {} : { links: unseen }),
  };
}

/** One comment a feeder read on a card or on a pull request, with its text kept untrusted: `on` is the upstream id of what it was posted on and `onUrl` that item's web address, so a run's card or pull request can be matched; `createdAt` keeps a new feed from acting on old comments, `source` says whether it is on a card or a pull request, and `adopt` is set when it mentions Edgar's own account asking for work on a card not yet assigned to it, so the engine owes the card's assignee to Edgar; `replyTo` is the forge id of the comment this one answers in a thread, such as a reply under a review note; `thread` is set on a reply in a thread whose first comment the feeder read: `startedByEdgar` when Edgar's own account wrote that first comment or it mentions that account, and `firstComment`, its text, so the engine also reads it for the feed's mention words; `addressesOthers` is set when the feeder can tell who a comment mentions, true when its words open with a mention of a person other than Edgar's own account and never name that account; `holder` is who had the card the comment is on when the feeder read the comment, when it can tell. A field left out means the feeder cannot tell, and the engine acts as it would without it, except a left-out `holder`, which never picks a card Edgar filed back up, since Edgar works only on its own cards. */
export interface FeedComment {
  readonly commentId: string;
  readonly on: UpstreamId;
  readonly onUrl: string;
  readonly author: { readonly id: string; readonly email: string | undefined };
  readonly body: UntrustedText;
  readonly url: string;
  readonly createdAt: string;
  readonly source: 'card' | 'pull';
  readonly adopt?: boolean;
  readonly replyTo?: string;
  readonly thread?: { readonly startedByEdgar: boolean; readonly firstComment?: UntrustedText };
  readonly addressesOthers?: boolean;
  readonly holder?: Assignee;
}

/** A line that opens or closes a fenced code block. */
const codeFence = /^\s*(```|~~~)/;

/**
 * Drops each code span from text: a run of backticks up to the next run of exactly as many, in one pass over the runs; a run with no such closer stays as it is.
 * @param text The text.
 * @returns The text without its code spans.
 */
function withoutCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const closers: (number | undefined)[] = [];
  const nextOfLength = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const length = (runs[index]?.end ?? 0) - (runs[index]?.start ?? 0);
    closers[index] = nextOfLength.get(length);
    nextOfLength.set(length, index);
  }
  let kept = '';
  let from = 0;
  let index = 0;
  while (index < runs.length) {
    const closer = closers[index];
    const opening = runs[index];
    const closing = closer === undefined ? undefined : runs[closer];
    if (closer === undefined || opening === undefined || closing === undefined) {
      index += 1;
      continue;
    }
    kept += text.slice(from, opening.start);
    from = closing.end;
    index = closer + 1;
  }
  return kept + text.slice(from);
}

/**
 * Keeps the words a person wrote in a comment's text: fenced code blocks, a fence left open to the end, code spans and quoted lines are dropped, so a handle inside code or a quote is not read as a mention.
 * @param text The comment's text.
 * @returns The text without them.
 */
export function commentProse(text: string): string {
  let inCode = false;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    if (codeFence.test(line)) inCode = !inCode;
    else if (!inCode && !line.trimStart().startsWith('>')) kept.push(line);
  }
  return withoutCodeSpans(kept.join('\n'));
}

/** One page of a poll: the items and comments, where to resume, and whether the feeder is caught up. */
export interface PollPage {
  readonly items: readonly FeedItem[];
  readonly comments?: readonly FeedComment[];
  readonly next: FeedPosition;
  readonly complete: boolean;
}

/** Why a person closed a finding in its scanner: they accept the risk, the finding is wrong, or the code does not use what it names. */
export const silenceReason = z.enum(['accepted', 'inaccurate', 'unused']);

/** Why a person closed a finding in its scanner. */
export type SilenceReason = z.infer<typeof silenceReason>;

/** One finding to close in its scanner on a person's word: the item, the person's words as the note, why, and when they decided (an ISO 8601 time), so a finding that changed since is left open. */
export interface Silence {
  readonly upstreamId: UpstreamId;
  readonly note: string;
  readonly reason: SilenceReason;
  readonly decidedAt: string;
}

/** Who a card is assigned to now: Edgar's own account, a person, or nobody. */
export type Assignee =
  | { readonly kind: 'edgar' }
  | { readonly kind: 'person'; readonly person: NoticePerson }
  | { readonly kind: 'nobody' };

/** Reads new and changed items from one source, one page per call; `machine` is true when a machine writes every item it reads, such as a log incident or a security alert, so a feeder entry may set trust = "team"; `silence`, on a mount that opts in, closes one of its findings in the scanner itself, with the person's words, and does nothing when it is already closed; `closesOnProof` lists the reasons that scanner takes a close for when Edgar decides it itself, on proof it checked in the code; a reason it leaves out, or a scanner without the list, is closed only on a person's word; `assignees`, on a tracker that can tell, reads who each card is assigned to now, leaving out a card it cannot find, so a run ends, writes nothing more to its card and is not retried once the card is no longer Edgar's; `item` reads one card by its id or its link, as a person names it, undefined when the source has no such card, so an Admin can start a run for that card without waiting for the next poll. `poll` gets the cards EDGAR runs still work on or wait on, `watched`, which a feeder whose filters can hide a card, such as by its assignee or its labels, also reads, with their comments, whatever its filters say. */
export interface Feeder {
  readonly machine?: boolean;
  readonly poll: (
    position: FeedPosition | null,
    signal: AbortSignal,
    watched?: readonly UpstreamId[],
  ) => Promise<Result<PollPage, ProviderError>>;
  readonly silence?: (
    silence: Silence,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  readonly closesOnProof?: readonly SilenceReason[];
  readonly assignees?: (
    ids: readonly UpstreamId[],
    signal: AbortSignal,
  ) => Promise<Result<ReadonlyMap<UpstreamId, Assignee>, ProviderError>>;
  readonly item?: (
    reference: string,
    signal: AbortSignal,
  ) => Promise<Result<FeedItem | undefined, ProviderError>>;
}
