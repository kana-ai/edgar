import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import { fromThrowing } from '../result/capture';
import type { Result } from '../result/value';
import type { UpstreamId } from './feeder';

/** What an owed write sets upstream: a comment, the status, the labels, one group of Edgar's own labels that leaves every other label alone, the "seen" reaction, or the assignee, which only ever becomes Edgar's own account. */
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

/** A card to file for a person: a key the same ask always gives, so filing it twice files one card, its title, and its text. */
export interface CardRequest {
  readonly key: string;
  readonly title: string;
  readonly body: string;
}

/** A card filed: its short key, such as ENG-412, and its link. */
export interface FiledCard {
  readonly key: string;
  readonly url: string;
}

/** Writes back to a tracker once, and reads back a write whose answer was lost. */
export interface Tracker {
  readonly write: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly remoteId: string }, ProviderError>>;
  /** Counts only markers on comments written by Edgar's own account, so nobody else can plant one ahead of a write. */
  readonly find: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<'present' | 'absent', ProviderError>>;
  /** Files a card assigned to Edgar's own account, once per request key; a tracker that files no cards leaves it out. */
  readonly file?: (
    card: CardRequest,
    signal: AbortSignal,
  ) => Promise<Result<FiledCard, ProviderError>>;
}

/**
 * Derives the operation id of an owed write from its row and version, never from model input.
 * @param row The owed write's row id.
 * @param version The version of the desired value.
 * @returns 32 hex characters, the same for the same row and version.
 */
export function operationId(row: string, version: number): string {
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
