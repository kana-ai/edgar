import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import { fromThrowing } from '../result/capture';
import type { Result } from '../result/value';
import { upstreamId, type UpstreamId } from './feeder';

/** What an owed write sets upstream: a comment, the status, which may also hand the card over in the same write, as its `assignee` says, the labels, one group of Edgar's own labels that leaves every other label alone, the "seen" reaction, or the assignee, Edgar's own account; both name who the card goes to as `assigneeOf` reads it. */
export type Slot =
  | `comment:${string}`
  | 'status'
  | 'labels'
  | `labels:${string}`
  | 'reaction:seen'
  | 'assignee';

const labelName = z.string().min(1).max(200);

/** What a `labels:<group>` write sets: the labels of the group a card wears now, and the group's other labels, by name or by a prefix they share, which come off; a label outside the group is never touched. */
export const LabelGroup = z.strictObject({
  on: z.array(labelName).max(10),
  off: z.array(labelName).max(50),
  prefix: labelName.optional(),
});

/** One group of labels a `labels:<group>` write sets. */
export type LabelGroup = z.output<typeof LabelGroup>;

/**
 * Reads the group a `labels:<group>` write sets from its desired value, a JSON object.
 * @param desired The owed write's desired value.
 * @returns The group, or undefined when the value is not one.
 */
export function labelGroupOf(desired: string): LabelGroup | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(desired),
    () => undefined,
  );
  const parsed = LabelGroup.safeParse(json.ok ? json.value : undefined);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Plans a label group on a card: the group's labels it wears and should not, and the ones it should wear and does not.
 * @param group The group.
 * @param worn The names of the labels the card wears.
 * @returns The names to take off and the names to put on; both empty when the card already says the right thing.
 */
export function groupChange(
  group: LabelGroup,
  worn: readonly string[],
): { readonly add: readonly string[]; readonly remove: readonly string[] } {
  const on = new Set(group.on);
  const off = new Set(group.off);
  const { prefix } = group;
  const remove = worn.filter(
    (name) => !on.has(name) && (off.has(name) || (prefix !== undefined && name.startsWith(prefix))),
  );
  return { add: group.on.filter((name) => !worn.includes(name)), remove };
}

/** Who an `assignee` write, or a `status` write that hands the card over, gives a card to: Edgar's own account, nobody, a workspace member by the email they signed in with, which a tracker that links accounts by email finds them by, or Edgar's own account only while the card is still with the member an EDGAR run handed it to (`back`), so a person who reassigned it since keeps it. */
export type AssigneeWrite =
  | { readonly kind: 'self' }
  | { readonly kind: 'nobody' }
  | { readonly kind: 'person'; readonly email: string }
  | { readonly kind: 'back'; readonly email: string };

const personPrefix = 'person:';

const backPrefix = 'back:';

/**
 * Names a workspace member as the desired value of an `assignee` write.
 * @param email The email the member signed in with.
 * @returns The desired value.
 */
export function personAssignee(email: string): string {
  return `${personPrefix}${email}`;
}

/**
 * Names a hand back to Edgar's own account that holds only while the card is still with the member an EDGAR run handed it to.
 * @param email The email of the member the card was handed to.
 * @returns The desired value.
 */
export function handBackAssignee(email: string): string {
  return `${backPrefix}${email}`;
}

/**
 * Reads who an `assignee` write gives a card to: `self`, `none`, `person:` and a member's email, or `back:` and the email of the member Edgar takes the card back from.
 * @param desired The owed write's desired value.
 * @returns The assignee, or undefined when the value is none of them.
 */
export function assigneeOf(desired: string): AssigneeWrite | undefined {
  if (desired === 'self') return { kind: 'self' };
  if (desired === 'none') return { kind: 'nobody' };
  const kind = desired.startsWith(personPrefix)
    ? 'person'
    : desired.startsWith(backPrefix)
      ? 'back'
      : undefined;
  if (kind === undefined) return undefined;
  const prefix = kind === 'person' ? personPrefix : backPrefix;
  const email = z.email().max(320).safeParse(desired.slice(prefix.length));
  return email.success ? { kind, email: email.data } : undefined;
}

/** One owed write to deliver: its operation id, the card, the slot, the desired value frozen when it was queued, and for a comment slot that replies, the upstream comment it answers. */
export interface OwedWrite {
  readonly operationId: string;
  readonly target: UpstreamId;
  readonly slot: Slot;
  readonly desired: string;
  readonly queuedAt: Date;
  /** The upstream comment this comment replies to; only a comment slot carries one, and a tracker without threads may quote it instead. */
  readonly parentId?: string;
}

/** A card to file: a key the same ask always gives, so filing it twice files one card, its title, its text, the labels it wears, the team it goes to when not the tracker's own pick, the person it is assigned to by email, and else whether it goes to Edgar's own account, which it does unless `assign` is false. */
export const CardRequest = z.strictObject({
  key: z.string().min(1).max(500),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(60_000),
  labels: z.array(labelName).max(10).optional(),
  team: z.string().min(1).max(100).optional(),
  assignee: z.email().max(320).optional(),
  assign: z.boolean().optional(),
});

/** A card to file. */
export type CardRequest = Readonly<z.output<typeof CardRequest>>;

/** An open card a tracker listed: its upstream id, which its writes name, its address, and its title and body, which stay text from outside. */
export interface ListedCard {
  readonly id: UpstreamId;
  readonly url: string;
  readonly title: string;
  readonly body: string;
}

/** A comment a read-back found, by the id the tracker gave it. */
export interface FoundComment {
  readonly comment: string;
}

/** A card filed: its short key, such as ENG-412, and its link. */
export interface FiledCard {
  readonly key: string;
  readonly url: string;
}

/** A card a tracker found by its short key: its upstream id, which its writes name, its short key and its link. */
export interface FoundCard extends FiledCard {
  readonly id: UpstreamId;
}

/** Which open cards to list: those that wear a label, in a team or project or the tracker's own pick, from a cursor, at most so many. */
export interface CardQuery {
  readonly label: string;
  readonly team?: string;
  readonly cursor: string | null;
  readonly limit: number;
}

/** One page of open cards, and the cursor of the next page, null on the last. */
export interface CardPage {
  readonly cards: readonly ListedCard[];
  readonly next: string | null;
}

/** A card's title, text and version exactly as the tracker stores them, so a later read of the same version gives the same text, and whether it is still open. */
export interface StoredCard {
  readonly title: string;
  readonly body: string;
  readonly version: string;
  readonly open: boolean;
}

/** Reads and replaces the text of a card Edgar filed, leaving its title, labels and assignee alone. */
export interface CardRetext {
  /** Reads the card as the tracker stores it: undefined only when the tracker answers that it has no such card. */
  readonly read: (
    card: UpstreamId,
    signal: AbortSignal,
  ) => Promise<Result<StoredCard | undefined, ProviderError>>;
  /** Replaces the card's text once, and answers the card as the tracker stores it after the write, which may differ from the text sent when the tracker rewrites it. */
  readonly write: (
    card: UpstreamId,
    body: string,
    signal: AbortSignal,
  ) => Promise<Result<StoredCard, ProviderError>>;
}

/** Writes back to a tracker once, and reads back a write whose answer was lost. */
export interface Tracker {
  /** Answers `skipped` with the reason when the write landed but left part of it undone on purpose, such as an assignee the tracker has no account for, so the run's own journal can say why. */
  readonly write: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly remoteId: string; readonly skipped?: string }, ProviderError>>;
  /** Counts only comments written by Edgar's own account, by their marker or by the id the write created them under, so nobody else can plant one ahead of a write; a comment found by its id is answered with that id, so a feed knows it as Edgar's own. */
  readonly find: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<'present' | 'absent' | FoundComment, ProviderError>>;
  /** Answers the id a comment write will be created under, for a tracker that lets Edgar choose a comment's id, so Edgar knows the comment as its own before it is sent, even when the answer is lost; a tracker that cannot choose ids leaves it out. */
  readonly commentId?: (write: OwedWrite) => string;
  /** Files a card once per request key, with its labels, assigned to Edgar's own account unless the request says not to; a tracker that files no cards leaves it out. */
  readonly file?: (
    card: CardRequest,
    signal: AbortSignal,
  ) => Promise<Result<FiledCard, ProviderError>>;
  /** The key prefixes of every card of the tracker's workspace, such as ENG for ENG-412, so text Edgar posts on a public forge drops their keys, and an item that answers requests, such as a pull request under review, is known to name one of its cards: the keys the mount's settings name joined with every key the workspace has, read on the first public need and again once an hour old, never while the mount is built; a failed read is a failure, never a shorter list. Required, so no tracker leaves its keys undropped by omission: one whose cards never take a key's shape answers an empty list. */
  readonly keyPrefixes: (signal: AbortSignal) => Promise<Result<readonly string[], ProviderError>>;
  /** Finds a card by its short key, such as ENG-412, so a run whose item names it writes to it by its id: undefined only when the tracker answers that it has no such card, and a failed read is a failure, never undefined. Optional: a tracker that leaves it out names no card for an item, and its runs file their own. */
  readonly cardOf?: (
    key: string,
    signal: AbortSignal,
  ) => Promise<Result<FoundCard | undefined, ProviderError>>;
  /** Lists the open cards that wear a label, one capped page at a time. Optional, since not every tracker lists cards. */
  readonly incidents?: (
    query: CardQuery,
    signal: AbortSignal,
  ) => Promise<Result<CardPage, ProviderError>>;
  /** Reads and replaces the text of a card Edgar filed. Optional: a tracker that leaves it out cannot refresh a filed card's text. */
  readonly retext?: CardRetext;
}

/**
 * Derives a version 4 UUID from text, the same for the same text.
 * @param text The text.
 * @returns The UUID.
 */
export function uuidOf(text: string): string {
  const hex = createHash('sha256').update(text).digest('hex');
  const variant = '89ab'.charAt(Number.parseInt(hex.charAt(16), 16) % 4);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Gives the id a tracker that chooses its cards' ids, as Linear does, files a card under, so the card can be written to before it is filed.
 * @param key The card's key.
 * @returns The card's upstream id.
 */
export function cardIdOf(key: string): UpstreamId {
  return upstreamId.parse(uuidOf(`card:${key}`));
}

/**
 * Reads the card a `file` write files from its desired value, a JSON object, under the key it names, else the key every try of the write repeats.
 * @param desired The owed write's desired value.
 * @param key The key the card is filed under when it names none.
 * @returns The card, or undefined when the value is not one.
 */
export function cardRequestOf(desired: string, key: string): CardRequest | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(desired),
    () => undefined,
  );
  const value = json.ok && typeof json.value === 'object' && json.value !== null ? json.value : {};
  const parsed = CardRequest.safeParse({ key, ...value });
  return parsed.success ? parsed.data : undefined;
}

/**
 * The hidden marker a card's body carries to name the incident it tracks.
 * @param fingerprint The incident's fingerprint, 16 hex characters.
 * @returns The marker text.
 */
export function incidentMarker(fingerprint: string): string {
  return `<!-- edgar:incident=${fingerprint} -->`;
}

/**
 * The hidden marker a card's body carries to name the log source whose finding it tracks, so a run that works on the card is known to work on that source's own finding.
 * @param source The log source's mount id.
 * @returns The marker text.
 */
export function sourceMarker(source: string): string {
  return `<!-- edgar:source=${source} -->`;
}

/**
 * Reads the incident a card's body names by its marker: the last one, which Edgar writes after everything else, since a quoted log line can hold another.
 * @param body The card's body.
 * @returns The fingerprint, or undefined when the body carries no marker.
 */
export function markedIncident(body: string): string | undefined {
  return [...body.matchAll(/<!-- edgar:incident=([0-9a-f]{16}) -->/g)].at(-1)?.[1];
}

/**
 * Derives the operation id of an owed write from its row and version, never from model input.
 * @param row The owed write's row id.
 * @param version The version of the desired value, or the key that names it.
 * @returns 32 hex characters, the same for the same row and version.
 */
export function operationId(row: string, version: number | string): string {
  return createHash('sha256').update(`${row}:${version}`).digest('hex').slice(0, 32);
}

/**
 * The hidden marker a comment carries so a lost answer can be read back.
 * @param operation The operation id.
 * @returns The marker text.
 */
export function marker(operation: string): string {
  return `<!-- edgar:op=${operation} -->`;
}
