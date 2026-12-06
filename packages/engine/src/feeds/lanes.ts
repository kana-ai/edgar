import {
  cardRequestOf,
  err,
  ok,
  operationId,
  problem,
  upstreamId,
  type CallFailure,
  type FiledCard,
  type OwedWrite as TrackerWrite,
  type Problem,
  type Result,
  type Slot,
  type Tracker,
} from '@edgar/core';
import { jsonb, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { noAnswer } from '../delivery/drain';
import { filedCardOf } from '../delivery/owe';
import type { OwedTarget, OwedWrite } from '../delivery/owed';
import { errors } from '../error';
import { unroutableWrite } from '../workflows/builtin';
import { noteSkip } from './moves';
import type { FeedSettings } from './sync';

/** The tracker a feed names when it writes back nowhere; it is never a mount. */
const noTracker = 'none';

/**
 * The failure of an owed write this release cannot turn into a tracker write: a slot it does not know may come from a newer release during an update, so it is tried again later; a card or value that does not fit never becomes a write.
 * @param write The owed write.
 * @returns error_owed_slot_unknown, temporary, or error_owed_unwritable, permanent, both unsent and naming the slot and card.
 */
function unwritable(write: OwedWrite): CallFailure {
  const names = { slot: write.slot, target: write.target };
  if (write.slot !== 'file' && !isSlot(write.slot))
    return {
      ...problem(errors, 'error_owed_slot_unknown', names),
      retry: 'temporary',
      progress: 'not_sent',
    };
  return {
    ...problem(errors, 'error_owed_unwritable', names),
    retry: 'permanent',
    progress: 'not_sent',
  };
}

const fixedSlots: ReadonlySet<string> = new Set(['status', 'labels', 'reaction:seen', 'assignee']);

/** How far before a row was first owed a read-back starts, so a worker clock ahead of the tracker's misses nothing. */
const clockMarginMilliseconds = 5 * 60 * 1000;

/**
 * Checks a slot name against the slots a tracker writes.
 * @param slot The owed write's slot.
 * @returns Whether it is status, labels, a group of Edgar's labels such as labels:stage, reaction:seen, assignee, or a comment with an id, such as reply:<comment id>.
 */
function isSlot(slot: string): slot is Slot {
  return (
    fixedSlots.has(slot) ||
    /^comment:[A-Za-z0-9_:-]{1,300}$/.test(slot) ||
    /^labels:[a-z][a-z0-9-]{0,30}$/.test(slot)
  );
}

/**
 * The time a read-back starts: when the row was first owed, read from its uuidv7 id, less a clock margin; no version of it was queued earlier, so a read-back from then misses nothing.
 * @param id The owed write's row id.
 * @returns The time in its first 48 bits, less the margin.
 */
function owedSince(id: string): Date {
  return new Date(
    Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16) - clockMarginMilliseconds,
  );
}

/**
 * Turns a claimed owed write into the write a tracker takes, with the operation id derived from its row and version, and the comment a reply answers.
 * @param write The claimed owed write.
 * @returns The tracker write, or undefined when its card, slot or text value does not fit.
 */
function trackerWrite(write: OwedWrite): TrackerWrite | undefined {
  const target = upstreamId.safeParse(write.target);
  if (!target.success || !isSlot(write.slot) || typeof write.desired !== 'string') return undefined;
  return {
    operationId: operationId(write.id, write.version),
    target: target.data,
    slot: write.slot,
    desired: write.desired,
    queuedAt: owedSince(write.id),
    ...(write.parentId === undefined ? {} : { parentId: write.parentId }),
  };
}

/**
 * Files the card a `file` row owes, keyed by the row's operation id, so a resend finds the card the first send filed.
 * @param tracker The row's tracker.
 * @param write The claimed owed write; `desired` is the card as JSON.
 * @param signal Cancels the call.
 * @returns The card's short key and link once it is filed, or the failure; a tracker that files no cards, or a value that is no card, is error_owed_unwritable.
 */
async function fileCard(
  tracker: Tracker,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<FiledCard, CallFailure>> {
  const key = operationId(write.id, write.version);
  const card = typeof write.desired === 'string' ? cardRequestOf(write.desired, key) : undefined;
  if (card === undefined || tracker.file === undefined) return err(unwritable(write));
  const filed = await tracker.file(card, signal);
  return filed.ok ? ok(filed.value) : err(filed.error);
}

/**
 * The mounts feeds write back to, built in this one place from their settings.
 * @param settings The settings of the feeds.
 * @returns Each tracker mount once, leaving out "none".
 */
export function trackerMounts(settings: readonly FeedSettings[]): ReadonlySet<string> {
  return new Set(settings.map((entry) => entry.tracker).filter((mount) => mount !== noTracker));
}

/**
 * Adapts trackers to the owed-write target, so write-back goes through the one drain: each card is the row's target, a possibly sent row is read back before any resend, and a resend keeps its operation id. A `file` row files a new card, which its key finds again, so its read-back is always absent and a resend files nothing twice. A comment answers with the id the tracker gave it, scoped by its mount's extension, so feeds of every mount of that extension know it as Edgar's own; a tracker that lets Edgar choose a comment's id names it before the send.
 * @param built The trackers by mount id; a team tracker's caller passes it only the writes Edgar may make there; a "none" mount is left out.
 * @param noted Tells a write's run why the write left part of it undone; without it a skip is told nowhere.
 * @param kinds The extension of each mount, which scopes a comment's id; a mount it does not name scopes by its own id.
 * @returns The owed-write target.
 */
export function trackerTarget(
  built: ReadonlyMap<string, Tracker>,
  noted?: SkipNote,
  kinds: ReadonlyMap<string, string> = new Map(),
): OwedTarget {
  const trackers = new Map([...built].filter(([mount]) => mount !== noTracker));
  const own = (write: OwedWrite, comment: string) => ({
    comment,
    tracker: kinds.get(write.extension) ?? write.extension,
  });
  return {
    find: async (write, signal) => {
      const tracker = trackers.get(write.extension);
      if (tracker === undefined) return err(unroutableWrite(write));
      if (write.slot === 'file') return ok('absent');
      const operation = trackerWrite(write);
      if (operation === undefined) return err(unwritable(write));
      const found = await tracker.find(operation, signal);
      if (!found.ok) return found;
      return ok(typeof found.value === 'string' ? found.value : own(write, found.value.comment));
    },
    own: (write) => {
      const chosen = trackers.get(write.extension)?.commentId;
      const operation = trackerWrite(write);
      if (chosen === undefined || operation === undefined || !write.slot.startsWith('comment:'))
        return undefined;
      return own(write, chosen(operation));
    },
    write: async (write, signal) => {
      const tracker = trackers.get(write.extension);
      if (tracker === undefined) return err(unroutableWrite(write));
      if (write.slot === 'file') return fileCard(tracker, write, signal);
      const operation = trackerWrite(write);
      if (operation === undefined) return err(unwritable(write));
      const written = await tracker.write(operation, signal);
      if (!written.ok) return err(written.error);
      const landed = write.slot.startsWith('comment:')
        ? own(write, written.value.remoteId)
        : undefined;
      const reason = written.value.skipped;
      if (reason === undefined || noted === undefined || write.runId === null) return ok(landed);
      const told = await noted(write, reason);
      return told.ok ? ok(landed) : err(noAnswer);
    },
  };
}

/** Tells the run an owed write belongs to why the write left part of it undone, such as an assignee the tracker has no account for; a write that landed is never sent again for it. */
export type SkipNote = (
  write: OwedWrite,
  reason: string,
) => Promise<Result<void, Problem | DatabaseFailure>>;

/**
 * Builds the skip note the owed-write lane gives its trackers: each skip lands on its run's journal in its own transaction.
 * @param database The typed database.
 * @returns The skip note.
 */
export function journalSkips(database: Database): SkipNote {
  return async (write, reason) => {
    const run = write.runId;
    if (run === null) return ok(undefined);
    const skip = { mount: write.extension, target: write.target, slot: write.slot, reason };
    return transaction(database, (open) => noteSkip(open, run, skip));
  };
}

/**
 * Keeps the short key a tracker gave a filed card on the card's record, which every card Edgar files has, and on the run whose own card it is, the run's `card` setting, as the run's `filed` setting, so the run's notices name it; a card a run files beside its own, such as a finding of an investigation, is kept on its record only. A failed keep fails the write, whose resend finds the same card.
 * @param target The owed-write target.
 * @param database The typed database.
 * @returns The same target, keeping each filed card.
 */
export function keptFiled(target: OwedTarget, database: Database): OwedTarget {
  return {
    find: async (write, signal) => target.find(write, signal),
    ...(target.own === undefined ? {} : { own: target.own }),
    write: async (write, signal) => {
      const written = await target.write(write, signal);
      if (!written.ok || written.value === undefined || !('key' in written.value)) return written;
      const filed = { key: written.value.key, url: written.value.url };
      const card = filedCardOf(write.desired) ?? write.target;
      const run = write.runId;
      const kept = await transaction(database, async (open) => {
        await open
          .updateTable('filed_cards')
          .set({ key: filed.key })
          .where('tracker', '=', write.extension)
          .where('card', '=', card)
          .execute();
        if (run !== null)
          await sql`UPDATE runs SET settings = settings || ${jsonb({ filed })} WHERE id = ${run} AND settings->>'card' = ${write.target}`.execute(
            open,
          );
        return ok(undefined);
      });
      return kept.ok ? written : kept;
    },
  };
}
