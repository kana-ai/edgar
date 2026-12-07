import {
  cardRequestOf,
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
import type { Redact } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { recordAudit } from '../store/audit';
import { cardBody } from './mirror';
import { feedHome } from './moves';
import { cleanedText, sameText, type ItemText } from './text';

/** What came of one filed card: its text written, or would be on a dry run; or why it was left as it is: an earlier refresh wrote it, it already says the new text, it is closed, the tracker has no such card, no run of Edgar's holds it, a person edited it, or a call failed. */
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

/** What a refresh did, card by card; whether it stopped early, at a tracker's rate limit or once its time was up; and the card a next refresh goes on after, null once every card was looked at. */
export interface RetextReport {
  readonly cards: readonly RetextedCard[];
  readonly stopped: 'rate_limited' | 'time' | null;
  readonly after: string | null;
}

/** How a refresh runs: the capability of each tracker mount, the short keys of the cards it looks at, every filed card when undefined, the card it goes on after, whether it only lists, who asked, the redactor every text sent outward passes, how long it may look at cards before it stops, and what stops it before the next card. */
export interface RetextOptions {
  readonly trackers: ReadonlyMap<string, { readonly retext?: CardRetext | undefined }>;
  readonly keys: readonly string[] | undefined;
  readonly after: string | undefined;
  readonly dryRun: boolean;
  readonly actor: MemberId | null;
  readonly redact: Redact;
  readonly budgetMilliseconds: number;
  readonly signal: AbortSignal;
}

/** The longest one tracker call may take; the write and its read-back stay under the ten seconds a transaction may wait idle. */
const callMilliseconds = 3_000;

/** The text and link a refreshed card's text is built from, as its run's item carries them. */
const RunItem = z.object({ body: z.string(), url: z.string().min(1) });

/** A filed card's record as far as an edit goes: the text a poll last kept, the baseline the first read after filing kept, and the filing Edgar owed for it. */
interface CardRecord {
  readonly title: string | null;
  readonly body: string | null;
  readonly baseline_title: string | null;
  readonly baseline_body: string | null;
  readonly filing: JsonValue | null;
}

/** One filed card a refresh looks at: its record, whether an earlier refresh wrote its text, and the item and source mount of its newest run with an item. */
interface Candidate extends CardRecord {
  readonly tracker: string;
  readonly card: string;
  readonly key: string | null;
  readonly refreshed: boolean;
  readonly item: JsonValue | null;
  readonly mount: string | null;
}

/** A card the refresh writes: its candidate, its id, the text it gets, its text as read, cleaned as a poll stores it, and the tracker's capability. */
interface Target {
  readonly candidate: Candidate;
  readonly card: UpstreamId;
  readonly body: string;
  readonly live: StoredCard;
  readonly text: ItemText;
  readonly retext: CardRetext;
}

/**
 * Bounds one tracker call by time alone, so a caller who goes away never cuts a write off between the tracker and the record.
 * @returns The signal of the call.
 */
function timed(): AbortSignal {
  return AbortSignal.timeout(callMilliseconds);
}

/**
 * Reads the filed cards a refresh looks at, oldest filed first, after the card it goes on after: each with whether an earlier refresh wrote it, the item and source mount of the newest run of Edgar's that holds it with an item, and the filing Edgar owed for it.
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
  const refreshed = sql<boolean>`EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'card.text_refreshed' AND l.target = c.card)`;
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
      .select(['c.tracker', 'c.card', 'c.key', 'c.title', 'c.body', 'r.item', 'r.mount'])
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
 * Tells whether a person changed a filed card's words since Edgar filed it: its text read now, or the text a poll last kept, differs from the baseline the first read after filing kept; for a card no poll read since, its text read now differs from the filing Edgar owed, and with no filing on record it counts as edited, since nothing tells.
 * @param row The record's kept text and baseline, and the filing.
 * @param card The card's id, the key of a filing that names none.
 * @param live The card's text read now, cleaned as a poll stores it.
 * @returns True when a person's words would be overwritten.
 */
function edited(row: CardRecord, card: string, live: ItemText): boolean {
  const { baseline_title: title, baseline_body: body } = row;
  if (title === null || body === null) {
    const filed = typeof row.filing === 'string' ? cardRequestOf(row.filing, card) : undefined;
    return filed === undefined || !sameText(filed, live);
  }
  const baseline = { title, body };
  const kept =
    row.title === null || row.body === null ? live : { title: row.title, body: row.body };
  return !sameText(baseline, live) || !sameText(baseline, kept);
}

/**
 * Writes the card's new text, and when the answer was lost after the request may have reached the tracker, reads the card back: a text that changed since the read before the write is taken as the one the write stored.
 * @param target The card, its new text, its text before and the capability.
 * @returns The card as the tracker stores it after the write, or the write's failure.
 */
async function written(target: Target): Promise<Result<StoredCard, ProviderError>> {
  const sent = await target.retext.write(target.card, target.body, timed());
  if (sent.ok || sent.error.progress === 'not_sent' || sent.error.progress === 'refused')
    return sent;
  const back = await target.retext.read(target.card, timed());
  if (!back.ok || back.value === undefined || back.value.body === target.live.body) return sent;
  return ok(back.value);
}

/**
 * Keeps the card as the tracker stored it after the write on its record, as its newest text and as the baseline, so a poll that reads that version sees no edit.
 * @param open The refresh's transaction.
 * @param candidate The card's record.
 * @param card The card as the tracker stores it.
 * @returns Once kept.
 */
async function keepRetext(
  open: DatabaseTransaction,
  candidate: Candidate,
  card: StoredCard,
): Promise<void> {
  const text = cleanedText(card.title, card.body);
  await open
    .updateTable('filed_cards')
    .set({
      title: text.title,
      body: text.body,
      upstream_version: card.version,
      baseline_title: text.title,
      baseline_body: text.body,
    })
    .where('tracker', '=', candidate.tracker)
    .where('card', '=', candidate.card)
    .execute();
}

/**
 * Writes one card's new text in one transaction that holds its record's row from before the write until its new text and baseline are kept, so a poll's write of the same row waits and then finds its text the baseline; the record is checked again under the lock, so an edit a poll kept meanwhile still counts, and the audit entry is written before the write, so only the one update of the record follows it.
 * @param database The typed database.
 * @param target The card, its new text, its text before and the capability.
 * @param actor Who asked.
 * @returns refreshed, edited, or missing for a record that is gone; or the failure, which writes nothing.
 */
function refresh(
  database: Database,
  target: Target,
  actor: MemberId | null,
): Promise<Result<'refreshed' | 'edited' | 'missing', ProviderError | DatabaseFailure>> {
  const { candidate } = target;
  return transaction(database, async (open) => {
    const row = await open
      .selectFrom('filed_cards')
      .select(['title', 'body', 'baseline_title', 'baseline_body'])
      .where('tracker', '=', candidate.tracker)
      .where('card', '=', candidate.card)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) return ok('missing');
    if (edited({ ...row, filing: candidate.filing }, candidate.card, target.text))
      return ok('edited');
    const detail = {
      key: candidate.key,
      tracker: candidate.tracker,
      oldLength: target.text.body.length,
      newLength: target.body.length,
    };
    const entry = { actor, action: 'card.text_refreshed', target: candidate.card };
    await recordAudit(open, { ...entry, detail });
    const stored = await written(target);
    if (!stored.ok) return stored;
    await keepRetext(open, candidate, stored.value);
    return ok('refreshed');
  });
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
 * Reads one card live and decides whether it gets the new text: a closed card, one that already says it, and one a person edited are left as they are.
 * @param candidate The card's record.
 * @param retext The tracker's capability.
 * @param body The new text.
 * @returns The card to write, or what came of it.
 */
async function targetOf(
  candidate: Candidate,
  retext: CardRetext,
  body: string,
): Promise<Target | Done> {
  const base = { ...entryOf(candidate), newLength: body.length };
  const card = upstreamId.parse(candidate.card);
  const live = await retext.read(card, timed());
  if (!live.ok) return failed(base, live.error);
  if (live.value === undefined) return { entry: { ...base, outcome: 'missing' }, stop: false };
  const text = cleanedText(live.value.title, live.value.body);
  const sized = { ...base, currentLength: text.body.length };
  const left: RetextOutcome | undefined = !live.value.open
    ? 'closed'
    : sameText({ title: live.value.title, body }, text)
      ? 'same_text'
      : edited(candidate, candidate.card, text)
        ? 'edited'
        : undefined;
  if (left !== undefined) return { entry: { ...sized, outcome: left }, stop: false };
  return { candidate, card, body, live: live.value, text, retext };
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
 * Looks at one filed card: a card no run of Edgar's holds with an item, one an earlier refresh wrote, and one on a tracker that cannot replace a text, are left before any call; otherwise its text is read and written as `targetOf` and `refresh` decide.
 * @param database The typed database.
 * @param candidate The card's record.
 * @param options The trackers, the redactor, whether it only lists and who asked.
 * @returns What came of it.
 */
async function retextOne(
  database: Database,
  candidate: Candidate,
  options: RetextOptions,
): Promise<Done> {
  const base = entryOf(candidate);
  const item = RunItem.safeParse(candidate.item).data;
  if (item === undefined || candidate.mount === null) return { entry: base, stop: false };
  if (candidate.refreshed) return { entry: { ...base, outcome: 'refreshed_before' }, stop: false };
  const retext = options.trackers.get(candidate.tracker)?.retext;
  if (retext === undefined) {
    const mount = { mount: candidate.tracker };
    return failed(base, problem(errors, 'error_card_retext_unsupported', mount));
  }
  const body = z.string().parse(options.redact(cardBody(candidate.mount, item)));
  const target = await targetOf(candidate, retext, body);
  if ('entry' in target) return target;
  const sized = { ...base, currentLength: target.text.body.length, newLength: body.length };
  if (options.dryRun) return { entry: { ...sized, outcome: 'planned' }, stop: false };
  const done = await refresh(database, target, options.actor);
  return done.ok
    ? { entry: { ...sized, outcome: done.value }, stop: false }
    : failed(sized, done.error);
}

/**
 * Gives each open card Edgar filed the full text a new filing carries, built from the item of its newest run, one card at a time: the tracker stores the new text, and the card's record keeps what the tracker stored as its newest text and its baseline, so the next poll counts no edit and starts no run. A closed card, one no run of Edgar's holds, one an earlier refresh wrote, one that already says the new text and one a person edited are left as they are. Nothing else changes: no run starts, no comment is owed and no message is sent; each card written gets one audit entry. A dry run reads the cards and writes nothing. It stops at a tracker's rate limit, and once its time is up or its caller went away, after the card under way, naming the card a next refresh goes on after.
 * @param database The typed database.
 * @param options The trackers, the cards' keys, the card to go on after, whether it only lists, who asked, the redactor, the time it may take and what stops it.
 * @returns What came of each card it looked at and where to go on, or the database failure of the first read.
 */
export async function retextCards(
  database: Database,
  options: RetextOptions,
): Promise<Result<RetextReport, DatabaseFailure>> {
  const candidates = await candidatesOf(database, options);
  if (!candidates.ok) return candidates;
  const started = Date.now();
  const cards: RetextedCard[] = [];
  for (const [index, candidate] of candidates.value.entries()) {
    const done = await retextOne(database, candidate, options);
    if (done.stop)
      return ok({
        cards: [...cards, done.entry],
        stopped: 'rate_limited',
        after: lastOf(cards, options),
      });
    cards.push(done.entry);
    const late = Date.now() - started >= options.budgetMilliseconds || options.signal.aborted;
    if (late && index < candidates.value.length - 1)
      return ok({ cards, stopped: 'time', after: candidate.card });
  }
  return ok({ cards, stopped: null, after: null });
}

/**
 * Names the card a refresh that stopped at a failure goes on after: the last card it finished, else the card it went on after itself.
 * @param cards The cards it finished.
 * @param options The card it went on after.
 * @returns The card's id, or null to start from the first.
 */
function lastOf(
  cards: readonly RetextedCard[],
  options: Pick<RetextOptions, 'after'>,
): string | null {
  return cards.at(-1)?.card ?? options.after ?? null;
}
