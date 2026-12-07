import {
  cardRequestOf,
  err,
  ok,
  problem,
  upstreamId,
  type CardRetext,
  type MemberId,
  type Problem,
  type ProviderError,
  type Result,
  type StoredCard,
  type UpstreamId,
} from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { outwardRedactor } from '../delivery/owe';
import { errors } from '../error';
import { recordAudit } from '../store/audit';
import { cardBody } from './mirror';
import { feedHome } from './moves';
import { cleanedText, sameText, sameWords, type ItemText } from './text';

/** What came of one filed card: its text written, or would be on a dry run; or why it was left as it is: an earlier refresh wrote it, it already says the new text, it is closed, the tracker has no such card, no run of Edgar's holds it, a person edited it, or a call failed or went unconfirmed. */
export type RetextOutcome =
  | 'refreshed'
  | 'planned'
  | 'refreshed_before'
  | 'same_text'
  | 'closed'
  | 'missing'
  | 'no_run'
  | 'edited'
  | 'failed';

/** One filed card a refresh looked at: its id, short key and tracker mount, the length of its text now and of the text it gets, each when read, what came of it, and the code of a failure. */
export interface RetextedCard {
  readonly card: string;
  readonly key: string | null;
  readonly tracker: string;
  readonly currentLength: number | null;
  readonly newLength: number | null;
  readonly outcome: RetextOutcome;
  readonly code: string | null;
}

/** What a refresh did, card by card; whether it stopped early, at a tracker's rate limit or once its time was up; and the card a next refresh goes on after, null to start from the first card or once every card was looked at. */
export interface RetextReport {
  readonly cards: readonly RetextedCard[];
  readonly stopped: 'rate_limited' | 'time' | null;
  readonly after: string | null;
}

/** How a refresh runs: the capability of each tracker mount, the short keys of the cards it looks at, every filed card when undefined, the card it goes on after, whether it only lists, who asked, the credential values every text sent outward is redacted of, as the filing lane redacts them, how long it may take, and what stops it before the next card. */
export interface RetextOptions {
  readonly trackers: ReadonlyMap<string, { readonly retext?: CardRetext | undefined }>;
  readonly keys: readonly string[] | undefined;
  readonly after: string | undefined;
  readonly dryRun: boolean;
  readonly actor: MemberId | null;
  readonly outwardSecrets: readonly string[];
  readonly budgetMilliseconds: number;
  readonly signal: AbortSignal;
}

/** The longest one tracker call may take; with the half second each of a card's two transactions may wait for its row, its two reads, the write and the read-back stay under the ten seconds a request may wait for an answer. */
const callMilliseconds = 2_000;

/** The longest a card's transactions may wait for its record's row, together. */
const lockMilliseconds = 1_000;

/** The text and link a refreshed card's text is built from, as its run's item carries them. */
const RunItem = z.object({ body: z.string(), url: z.string().min(1) });

/** A filed card's record as far as an edit goes: the text and version a poll last kept, the baseline the first read after filing kept, and the filing Edgar owed for it. */
interface CardRecord {
  readonly title: string | null;
  readonly body: string | null;
  readonly upstream_version: string | null;
  readonly baseline_title: string | null;
  readonly baseline_body: string | null;
  readonly filing: JsonValue | null;
}

/** One filed card a refresh looks at: its record, whether an earlier refresh confirmed its text, and the item and source mount of its newest run with an item. */
interface Candidate extends CardRecord {
  readonly tracker: string;
  readonly card: string;
  readonly key: string | null;
  readonly refreshed: boolean;
  readonly item: JsonValue | null;
  readonly mount: string | null;
}

/** A card the refresh may write: its candidate, its id, the text it gets and the tracker's capability. */
interface Target {
  readonly candidate: Candidate;
  readonly card: UpstreamId;
  readonly body: string;
  readonly retext: CardRetext;
}

/** What came of one card as its transaction or its dry run decided: the outcome, its text's length when read, and the code of an unconfirmed write. */
interface Decided {
  readonly outcome: RetextOutcome;
  readonly currentLength: number | null;
  readonly code: string | null;
}

/**
 * Bounds one tracker call by time alone, so a caller who goes away never cuts a write off between the tracker and the record.
 * @returns The signal of the call.
 */
function timed(): AbortSignal {
  return AbortSignal.timeout(callMilliseconds);
}

/**
 * Reads the filed cards a refresh looks at, oldest filed first, after the card it goes on after: each with whether an earlier refresh confirmed it, the item and source mount of the newest run of Edgar's that holds it with an item, and the filing Edgar owed for it.
 * @param database The typed database.
 * @param options The short keys to look at, or undefined for every filed card, and the card to go on after.
 * @returns The candidates, or the database failure.
 */
function candidatesOf(
  database: Database,
  options: Pick<RetextOptions, 'keys' | 'after'>,
): Promise<Result<readonly Candidate[], DatabaseFailure>> {
  const { keys, after } = options;
  const later = sql<boolean>`((c.filed_at, c.tracker, c.card) > (SELECT a.filed_at, a.tracker, a.card FROM filed_cards a WHERE a.card = ${after ?? ''} ORDER BY a.tracker LIMIT 1))`;
  const refreshed = sql<boolean>`EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'card.text_refreshed' AND l.target = c.card AND l.detail->>'confirmed' = 'true')`;
  const holds = sql<boolean>`(runs.settings->>'tracker' = c.tracker AND runs.settings->>'card' = c.card AND NOT (runs.settings ? 'named'))`;
  const item = sql<JsonValue | null>`coalesce(runs.input->'item', runs.input->'input'->'item')`;
  const mount = sql<
    string | null
  >`(SELECT f.extension FROM feeds f WHERE f.project_id = ${feedHome('runs')} AND f.name = runs.settings->>'feed' ORDER BY f.archived_at IS NULL DESC, f.created_at DESC LIMIT 1)`;
  return read(database, (reader) =>
    reader
      .selectFrom('filed_cards as c')
      .leftJoinLateral(
        (query) =>
          query
            .selectFrom('runs')
            .select([item.as('item'), mount.as('mount')])
            .where(holds)
            .where(sql<boolean>`${item} IS NOT NULL`)
            .orderBy('runs.created_at', 'desc')
            .limit(1)
            .as('r'),
        (join) => join.onTrue(),
      )
      .leftJoin('owed_writes as w', (join) =>
        join
          .onRef('w.extension', '=', 'c.tracker')
          .onRef('w.target', '=', 'c.card')
          .on('w.slot', '=', 'file'),
      )
      .select(['c.tracker', 'c.card', 'c.key', 'c.title', 'c.body', 'c.upstream_version'])
      .select(['r.item', 'r.mount'])
      .select(['c.baseline_title', 'c.baseline_body', 'w.desired as filing'])
      .select(refreshed.as('refreshed'))
      .$if(keys !== undefined, (query) => query.where('c.key', 'in', keys ?? []))
      .$if(after !== undefined, (query) => query.where(later))
      .orderBy('c.filed_at')
      .orderBy('c.tracker')
      .orderBy('c.card')
      .execute(),
  );
}

/**
 * Tells whether a filed card with the given id exists, so a refresh never takes a card it does not know as one to go on after and answers as if every card was done.
 * @param database The typed database.
 * @param card The card's id.
 * @returns Nothing when it exists, `error_card_after_unknown`, or the database failure.
 */
async function knownAfter(
  database: Database,
  card: string,
): Promise<Result<undefined, Problem | DatabaseFailure>> {
  const found = await read(database, (reader) =>
    reader.selectFrom('filed_cards').select('card').where('card', '=', card).executeTakeFirst(),
  );
  if (!found.ok) return found;
  return found.value === undefined
    ? err(problem(errors, 'error_card_after_unknown', { card }))
    : ok(undefined);
}

/**
 * Tells whether a person changed a filed card's words since Edgar filed it: its text read now, or the text a poll last kept, differs from the baseline the first read after filing kept, both as the tracker stores them; for a card no poll read since, its text read now says other words than the filing Edgar owed, which the tracker may have rewritten in its own markdown, and with no filing on record it counts as edited, since nothing tells.
 * @param row The record's kept text and baseline, and the filing.
 * @param card The card's id, the key of a filing that names none.
 * @param live The card's text read now, cleaned as a poll stores it.
 * @returns True when a person's words would be overwritten.
 */
function edited(row: CardRecord, card: string, live: ItemText): boolean {
  const { baseline_title: title, baseline_body: body } = row;
  if (title === null || body === null) {
    const filed = typeof row.filing === 'string' ? cardRequestOf(row.filing, card) : undefined;
    return filed === undefined || !sameWords(filed, live);
  }
  const baseline = { title, body };
  const kept =
    row.title === null || row.body === null ? live : { title: row.title, body: row.body };
  return !sameText(baseline, live) || !sameText(baseline, kept);
}

/**
 * Decides from a card read now whether it gets the new text: a closed card, one that already says its words, and one a person edited are left as they are.
 * @param row The card's record.
 * @param target The card and its new text.
 * @param live The card as the tracker holds it.
 * @returns Why it is left, or undefined when it gets the text.
 */
function leftOf(row: CardRecord, target: Target, live: StoredCard): RetextOutcome | undefined {
  const text = cleanedText(live.title, live.body);
  if (!live.open) return 'closed';
  if (sameWords({ title: live.title, body: target.body }, text)) return 'same_text';
  return edited(row, target.candidate.card, text) ? 'edited' : undefined;
}

/**
 * Confirms what the tracker holds after a write from a read-back: after an answered write, the read-back unless its version is older than the write's; after a lost answer, the read-back when its text changed since the read before the write, which is taken as Edgar's write.
 * @param written The write's answer.
 * @param back The read-back.
 * @param before The card as read before the write.
 * @returns The card as the tracker holds it, or undefined when the write is unconfirmed.
 */
function confirmed(
  written: Result<StoredCard, ProviderError>,
  back: Result<StoredCard | undefined, ProviderError>,
  before: StoredCard,
): StoredCard | undefined {
  if (!back.ok || back.value === undefined) return undefined;
  if (!written.ok) return back.value.body === before.body ? undefined : back.value;
  const older = Date.parse(back.value.version) < Date.parse(written.value.version);
  return older ? undefined : back.value;
}

/** The text columns of a filed card's record. */
type KeptText = Omit<CardRecord, 'filing'>;

/**
 * The record of a card as the tracker holds it, its text both its newest text and its baseline, so a poll that reads that version sees no edit; with no card, no text, no version and no baseline, so the next read of the card becomes its baseline and no edit is counted.
 * @param card The card as the tracker holds it, or undefined for a write that went unconfirmed.
 * @returns The record's text columns.
 */
function keptOf(card: StoredCard | undefined): KeptText {
  const text = card === undefined ? undefined : cleanedText(card.title, card.body);
  const title = text?.title ?? null;
  const body = text?.body ?? null;
  const version = card?.version ?? null;
  return { title, body, upstream_version: version, baseline_title: title, baseline_body: body };
}

/**
 * Keeps the given text columns on a card's record.
 * @param open The transaction.
 * @param candidate The card's record.
 * @param kept The text columns.
 * @returns Once kept.
 */
async function keepRecord(
  open: DatabaseTransaction,
  candidate: Pick<Candidate, 'tracker' | 'card'>,
  kept: KeptText,
): Promise<void> {
  const { title, body, upstream_version, baseline_title, baseline_body } = kept;
  await open
    .updateTable('filed_cards')
    .set({ title, body, upstream_version, baseline_title, baseline_body })
    .where('tracker', '=', candidate.tracker)
    .where('card', '=', candidate.card)
    .execute();
}

/**
 * Writes the audit entry of a card whose text was written, confirmed or not.
 * @param open The transaction.
 * @param target The card and its new text.
 * @param entry Who asked, the length of the card's text before, and whether the write was confirmed.
 * @returns Once written.
 */
async function auditRetext(
  open: DatabaseTransaction,
  target: Target,
  entry: {
    readonly actor: MemberId | null;
    readonly oldLength: number | null;
    readonly confirmed: boolean;
  },
): Promise<void> {
  const { candidate } = target;
  await recordAudit(open, {
    actor: entry.actor,
    action: 'card.text_refreshed',
    target: candidate.card,
    detail: {
      key: candidate.key,
      tracker: candidate.tracker,
      oldLength: entry.oldLength,
      newLength: target.body.length,
      confirmed: entry.confirmed,
    },
  });
}

/** What a write that may have reached the tracker leaves behind for the code after its transaction. */
interface Sent {
  wrote: boolean;
  oldLength: number | null;
}

/** A card read under its record's lock that gets the new text: the record its edit is told from and the card as the tracker holds it. */
interface Going {
  readonly row: CardRecord;
  readonly live: StoredCard;
}

/** What came of a card that is left as it is because the tracker holds no such card or its record is gone. */
const missing: Decided = { outcome: 'missing', currentLength: null, code: null };

/** What came of a card a poll stored between the refresh's two transactions: nothing written, and the next refresh looks at it again. */
const busy: Decided = { outcome: 'failed', currentLength: null, code: 'error_card_retext_busy' };

/**
 * Holds a card's record row for the rest of the transaction, waiting at most half a second for it, and reads the card right after, so a person's edit since the record was read still counts. Given the record the first transaction found, it leaves the card busy, before any call, when a poll stored a text since that transaction forgot it.
 * @param open The transaction.
 * @param target The card, its new text and the capability.
 * @param record The record its edit is told from, or undefined for the record as the lock finds it.
 * @returns Why the card is left, the card that gets the text, or the read's failure.
 */
async function checked(
  open: DatabaseTransaction,
  target: Target,
  record: CardRecord | undefined,
): Promise<Result<Decided | Going, ProviderError>> {
  const { candidate } = target;
  await sql`SET LOCAL lock_timeout = '500ms'`.execute(open);
  const row = await open
    .selectFrom('filed_cards')
    .select(['title', 'body', 'upstream_version', 'baseline_title', 'baseline_body'])
    .where('tracker', '=', candidate.tracker)
    .where('card', '=', candidate.card)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) return ok(missing);
  if (record !== undefined && Object.values(row).some((value) => value !== null)) return ok(busy);
  const live = await target.retext.read(target.card, timed());
  if (!live.ok) return err(live.error);
  if (live.value === undefined) return ok(missing);
  const told = record ?? { ...row, filing: candidate.filing };
  const left = leftOf(told, target, live.value);
  const currentLength = cleanedText(live.value.title, live.value.body).body.length;
  return ok(
    left === undefined
      ? { row: told, live: live.value }
      : { outcome: left, currentLength, code: null },
  );
}

/**
 * Decides under the record's lock whether a card gets the new text, and when it does, commits its record with no text, no version and no baseline before anything is written, so a write that lands while the refresh fails or the process dies leaves a record whose next read becomes the baseline and counts no edit.
 * @param database The typed database.
 * @param target The card, its new text and the capability.
 * @returns Why the card is left, the card that gets the text, or the failure, which keeps the record as it was.
 */
function forgotten(
  database: Database,
  target: Target,
): Promise<Result<Decided | Going, ProviderError | DatabaseFailure>> {
  return transaction(
    database,
    async (open) => {
      const check = await checked(open, target, undefined);
      if (!check.ok || !('live' in check.value)) return check;
      await keepRecord(open, target.candidate, keptOf(undefined));
      return check;
    },
    { attempts: 1 },
  );
}

/**
 * Writes one card's new text in one transaction that holds its record's row from before the read until its text and baseline are kept, so a poll's write of the same row waits and then finds its text the baseline. It writes only over the record `forgotten` left with no text, so a failure or a stop at any point leaves that record; a card a poll stored since is left busy. The card is read again under the lock and its edit told from the record `forgotten` found, right before the write; a card left then gets that record back, so a person's edit since still counts. The text kept is what a read-back after the write answers; a write that may have landed and is not confirmed keeps no text and no baseline, and is reported failed, so the next poll takes what it reads as the baseline and starts nothing.
 * shortcut: a tracker that cannot update a card on a condition leaves the time between the read and the write for a person's edit to be overwritten; send the version read with the write once a tracker takes one.
 * shortcut: the row stays held for up to three calls while a poll waits at most two seconds for a lock, so that poll's page fails and is read again on its next tick; skip held rows in the poll if that ever happens often.
 * @param database The typed database.
 * @param target The card, its new text and the capability.
 * @param row The record its edit is told from, and that a card left gets back.
 * @param sent Where the transaction says whether the write may have reached the tracker.
 * @param actor Who asked.
 * @returns What came of the card, or the failure, which keeps the forgotten record.
 */
function written(
  database: Database,
  target: Target,
  row: CardRecord,
  sent: Sent,
  actor: MemberId | null,
): Promise<Result<Decided, ProviderError | DatabaseFailure>> {
  const { candidate } = target;
  return transaction(
    database,
    async (open): Promise<Result<Decided, ProviderError>> => {
      const check = await checked(open, target, row);
      if (!check.ok) return err(check.error);
      if (!('live' in check.value)) {
        if (check.value !== busy) await keepRecord(open, candidate, row);
        return ok(check.value);
      }
      const { live } = check.value;
      sent.oldLength = cleanedText(live.title, live.body).body.length;
      const answer = await target.retext.write(target.card, target.body, timed());
      if (!answer.ok && ['not_sent', 'refused'].includes(answer.error.progress))
        return err(answer.error);
      sent.wrote = true;
      const stored = confirmed(answer, await target.retext.read(target.card, timed()), live);
      await keepRecord(open, candidate, keptOf(stored));
      await auditRetext(open, target, { actor, ...sent, confirmed: stored !== undefined });
      return ok(stored === undefined ? unconfirmed(sent) : refreshedOf(sent));
    },
    { attempts: 1 },
  );
}

/**
 * The outcome of a confirmed write.
 * @param sent The length of the card's text before.
 * @returns The outcome.
 */
function refreshedOf(sent: Sent): Decided {
  return { outcome: 'refreshed', currentLength: sent.oldLength, code: null };
}

/**
 * The outcome of a write that may have landed and was not confirmed.
 * @param sent The length of the card's text before.
 * @returns The outcome.
 */
function unconfirmed(sent: Sent): Decided {
  return {
    outcome: 'failed',
    currentLength: sent.oldLength,
    code: 'error_card_retext_unconfirmed',
  };
}

/**
 * Writes a card's new text in two transactions: the first decides under the lock and forgets the card's record, the second writes and keeps what a read-back answers. When the second fails after a write that may have reached the tracker, the record stays forgotten and an audit entry says the write went unconfirmed.
 * shortcut: a poll that stores the card between the two transactions leaves it busy and keeps what it read as the baseline, so a person's edit made in those milliseconds starts no run; close it with a marker column if a poll ever lands there.
 * @param database The typed database.
 * @param target The card, its new text and the capability.
 * @param actor Who asked.
 * @returns What came of the card, or the failure.
 */
async function refreshed(
  database: Database,
  target: Target,
  actor: MemberId | null,
): Promise<Result<Decided, ProviderError | DatabaseFailure>> {
  const going = await forgotten(database, target);
  if (!going.ok) return going;
  if (!('live' in going.value)) return ok(going.value);
  const sent: Sent = { wrote: false, oldLength: null };
  const done = await written(database, target, going.value.row, sent, actor);
  if (done.ok || !sent.wrote) return done;
  const noted = await transaction(database, async (open) =>
    ok(await auditRetext(open, target, { actor, ...sent, confirmed: false })),
  );
  return noted.ok ? ok(unconfirmed(sent)) : noted;
}

/** What came of one card, and whether the refresh stops there. */
interface Done {
  readonly entry: RetextedCard;
  readonly stop: boolean;
}

/**
 * Records a card whose refresh failed, stopping the refresh at a rate limit.
 * @param entry The card as far as it was read.
 * @param failure The failure.
 * @returns What came of it.
 */
function failed(entry: RetextedCard, failure: Problem): Done {
  return {
    entry: { ...entry, outcome: 'failed', code: failure.code },
    stop: failure.kind === 'rate_limited',
  };
}

/**
 * Lists what a refresh would do to one card, reading it with no lock and writing nothing.
 * @param target The card, its new text and the capability.
 * @returns What would come of it, or the read's failure.
 */
async function planned(target: Target): Promise<Result<Decided, ProviderError>> {
  const live = await target.retext.read(target.card, timed());
  if (!live.ok) return live;
  if (live.value === undefined) return ok({ outcome: 'missing', currentLength: null, code: null });
  const currentLength = cleanedText(live.value.title, live.value.body).body.length;
  const left = leftOf(target.candidate, target, live.value);
  return ok({ outcome: left ?? 'planned', currentLength, code: null });
}

/**
 * The card's entry before anything was read.
 * @param candidate The card's record.
 * @returns The entry.
 */
function entryOf(candidate: Candidate): RetextedCard {
  const { card, key, tracker } = candidate;
  const lengths = { currentLength: null, newLength: null };
  return { card, key, tracker, ...lengths, outcome: 'no_run', code: null };
}

/**
 * Finds the card a refresh may write, or why it is left before any call: no run of Edgar's holds it with an item, an earlier refresh confirmed its text, or its tracker cannot replace a text.
 * @param candidate The card's record.
 * @param options The trackers and the credential values to redact.
 * @returns The card to write, or what came of it.
 */
function targetOf(candidate: Candidate, options: RetextOptions): Target | Done {
  const entry = entryOf(candidate);
  const item = RunItem.safeParse(candidate.item).data;
  if (item === undefined || candidate.mount === null) return { entry, stop: false };
  if (candidate.refreshed) return { entry: { ...entry, outcome: 'refreshed_before' }, stop: false };
  const retext = options.trackers.get(candidate.tracker)?.retext;
  if (retext === undefined) {
    const mount = { mount: candidate.tracker };
    return failed(entry, problem(errors, 'error_card_retext_unsupported', mount));
  }
  const redact = outwardRedactor(options.outwardSecrets);
  const body = z.string().parse(redact(cardBody(candidate.mount, item)));
  return { candidate, card: upstreamId.parse(candidate.card), body, retext };
}

/**
 * Looks at one card: lists it on a dry run, else writes it as `refresh` decides.
 * @param database The typed database.
 * @param target The card, its new text and the capability.
 * @param options Whether it only lists, and who asked.
 * @returns What came of it.
 */
async function retextOne(
  database: Database,
  target: Target,
  options: RetextOptions,
): Promise<Done> {
  const base = { ...entryOf(target.candidate), newLength: target.body.length };
  const done = options.dryRun
    ? await planned(target)
    : await refreshed(database, target, options.actor);
  if (!done.ok) return failed(base, done.error);
  return { entry: { ...base, ...done.value }, stop: false };
}

/**
 * Gives each open card Edgar filed the full text a new filing carries, built from the item of its newest run and redacted as the filing lane redacts it, one card at a time: the tracker stores the new text, and the card's record keeps what a read-back answers as its newest text and its baseline, so the next poll counts no edit and starts no run. A closed card, one no run of Edgar's holds, one an earlier refresh confirmed, one that already says the new words and one a person edited are left as they are. Nothing else changes: no run starts, no comment is owed and no message is sent; each card written gets one audit entry. A dry run reads the cards and writes nothing. It stops at a tracker's rate limit, before a card whose calls could pass its time, and once its caller went away, naming the card a next refresh goes on after; it always looks at one card that needs calls.
 * @param database The typed database.
 * @param options The trackers, the cards' keys, the card to go on after, whether it only lists, who asked, the credential values to redact, the time it may take and what stops it.
 * @returns What came of each card it looked at and where to go on, `error_card_after_unknown` for a card to go on after that does not exist, or the database failure of the first read.
 */
export async function retextCards(
  database: Database,
  options: RetextOptions,
): Promise<Result<RetextReport, Problem | DatabaseFailure>> {
  if (options.after !== undefined) {
    const known = await knownAfter(database, options.after);
    if (!known.ok) return known;
  }
  const candidates = await candidatesOf(database, options);
  if (!candidates.ok) return candidates;
  const started = Date.now();
  const worst = options.dryRun ? callMilliseconds : 4 * callMilliseconds + lockMilliseconds;
  const cards: RetextedCard[] = [];
  let called = false;
  for (const candidate of candidates.value) {
    const after = cards.at(-1)?.card ?? options.after ?? null;
    const target = targetOf(candidate, options);
    const late = Date.now() - started + worst > options.budgetMilliseconds;
    if (!('entry' in target) && called && (late || options.signal.aborted))
      return ok({ cards, stopped: 'time', after });
    const done = 'entry' in target ? target : await retextOne(database, target, options);
    called = called || !('entry' in target);
    if (done.stop) return ok({ cards: [...cards, done.entry], stopped: 'rate_limited', after });
    cards.push(done.entry);
  }
  return ok({ cards, stopped: null, after: null });
}
