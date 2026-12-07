import type { DatabaseTransaction, JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { sameText, type ItemText } from './text';
import type { StoredItem } from './types';

/** A JSON object, whose other keys stay as they are when the card's text replaces its item's. */
const jsonObject = z.record(z.string(), z.json());

/** The text an item in a run's input carries. */
const heldText = z.object({ title: z.string(), body: z.string() });

/** A run's settings as far as the card Edgar filed for it goes: the tracker mount and the card's id there; a run whose card is one its item named is no filed card's run. */
const filedSettings = z.object({
  tracker: z.string().min(1),
  card: z.string().min(1),
  named: z.never().optional(),
});

/** What a new run of a filed card starts with: its input, with the card's text when a person edited the card, and the version of that edit when the input it was given did not carry its text yet. */
export interface CardText {
  readonly input: JsonValue;
  readonly edited: string | undefined;
}

/**
 * Keeps what a feed read of a card Edgar filed on every record of that card, by its id alone as filedOf reads it: its newest title, body and version, and, the first time, the same title and body as the baseline that later versions are told apart from. The card is never stored as a feed item, so it shows in no feeder list or item view. A read older than the version kept, such as a page read before Edgar replaced the card's text and stored after, keeps nothing, so it never counts as an edit.
 * shortcut: the baseline is the first read after filing, the next poll, so a person who edits the card before that read is taken as the baseline; read the tracker's history of who changed the title and description if such an early edit must count.
 * @param open The transaction.
 * @param item The card as the feeder read it, its text cleaned as an item's is stored.
 * @returns Nothing.
 */
export async function keepCard(open: DatabaseTransaction, item: StoredItem): Promise<void> {
  const newer = sql<boolean>`(upstream_version IS NULL OR CASE WHEN pg_input_is_valid(upstream_version, 'timestamptz') AND pg_input_is_valid(${item.version}, 'timestamptz') THEN upstream_version::timestamptz <= ${item.version}::timestamptz ELSE true END)`;
  await open
    .updateTable('filed_cards')
    .set({
      title: item.title,
      body: item.body,
      upstream_version: item.version,
      baseline_title: sql<string>`coalesce(baseline_title, ${item.title})`,
      baseline_body: sql<string>`coalesce(baseline_body, ${item.body})`,
    })
    .where('card', '=', item.upstreamId)
    .where(newer)
    .execute();
}

/**
 * Reads the text a person gave a filed card after filing: its newest title and body when either differs from the baseline, since Edgar edits a filed card's description only when it refreshes its text, which keeps the text it wrote as the baseline.
 * @param open The transaction.
 * @param tracker The tracker mount the card was filed on.
 * @param card The card's id there.
 * @returns The text and the version it was read at, or undefined for a card nobody edited or no feed read.
 */
async function cardEdit(
  open: DatabaseTransaction,
  tracker: string,
  card: string,
): Promise<(ItemText & { readonly version: string }) | undefined> {
  const row = await open
    .selectFrom('filed_cards')
    .select(['title', 'body', 'upstream_version', 'baseline_title', 'baseline_body'])
    .where('tracker', '=', tracker)
    .where('card', '=', card)
    .executeTakeFirst();
  if (row === undefined || row.title === null || row.body === null) return undefined;
  if (row.upstream_version === null) return undefined;
  const text = { title: row.title, body: row.body };
  const baseline = { title: row.baseline_title, body: row.baseline_body };
  return sameText(baseline, text) ? undefined : { ...text, version: row.upstream_version };
}

/**
 * Finds what holds a run's item: its input, or the input a stage's state holds, as a retry from that stage starts with.
 * @param input The run's input.
 * @returns The object whose `item` is the card's item, that item, and how to put a changed holder back, or undefined when neither holds an item.
 */
function itemHolder(input: JsonValue) {
  const outer = jsonObject.safeParse(input).data;
  const top = jsonObject.safeParse(outer?.['item']).data;
  if (outer !== undefined && top !== undefined)
    return { holder: outer, item: top, put: (changed: JsonValue): JsonValue => changed };
  const inner = jsonObject.safeParse(outer?.['input']).data;
  const nested = jsonObject.safeParse(inner?.['item']).data;
  if (outer === undefined || inner === undefined || nested === undefined) return undefined;
  const put = (changed: JsonValue): JsonValue => ({ ...outer, input: changed });
  return { holder: inner, item: nested, put };
}

/**
 * The input a new run of a filed card starts with, whether a comment or an edit picked the card back up or a person retried its run: when a person edited the card's title or description after filing, its item takes the card's newest title and body, and every other field stays from the stored item; otherwise the input as it was. The card's text is outside text, which the prompts fence as they fence the item's.
 * @param open The transaction.
 * @param settings The run's settings, which name the tracker and the card Edgar filed there.
 * @param input The input the new run would start with.
 * @returns The input, and the version of the card's edit when the given input did not carry its text yet.
 */
export async function cardText(
  open: DatabaseTransaction,
  settings: JsonValue,
  input: JsonValue,
): Promise<CardText> {
  const filed = filedSettings.safeParse(settings);
  const found = itemHolder(input);
  if (!filed.success || found === undefined) return { input, edited: undefined };
  const edit = await cardEdit(open, filed.data.tracker, filed.data.card);
  if (edit === undefined) return { input, edited: undefined };
  const held = heldText.safeParse(found.item).data;
  const carried = held !== undefined && held.title === edit.title && held.body === edit.body;
  const item = { ...found.item, title: edit.title, body: edit.body };
  const changed = { ...found.holder, item };
  return { input: found.put(changed), edited: carried ? undefined : edit.version };
}
