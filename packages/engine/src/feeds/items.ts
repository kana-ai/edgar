import { problem, type FeedItem, type Trust } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';
import type { FailureFacts } from '../store/guard';
import { clean, cleanedText, clipBytes } from './text';
import { seenOf, sightingOf } from './recurrence';
import type { FiledRecord } from './trust';
import type { ClaimedFeed, PolledFeed, StoredItem } from './types';

const commentBytes = 8192;
const linkBytes = 2048;
const findingBytes = 500;
const findingLimit = 100;
const requestBytes = 200;
const contextItems = 50;
const columnCharacters = 300;
const nul = String.fromCodePoint(0);

/**
 * Finds the first field of an item that no cleaning makes fit its column: an id or version outside 1 to 300 characters or holding NUL, or a URL holding NUL.
 * @param item The item as the feeder read it.
 * @returns The field's name, or undefined when the item fits.
 */
export function misfitOf(item: FeedItem): string | undefined {
  const columns = {
    'upstream id': item.upstreamId,
    version: item.version,
    'author id': item.author.id,
  };
  const bad = Object.entries(columns).find(([, text]) => {
    const length = Array.from(text).length;
    return length < 1 || length > columnCharacters || text.includes(nul);
  });
  if (bad !== undefined) return bad[0];
  return item.url.includes(nul) ? 'url' : undefined;
}

/**
 * The failure a skipped item leaves on its cursor.
 * @param item The item.
 * @param field The field that does not fit.
 * @returns The failure facts.
 */
export function skippedFacts(item: FeedItem, field: string): FailureFacts {
  const skipped = problem(errors, 'error_feed_item_invalid', {
    item: clean(item.upstreamId),
    field,
  });
  return { ...skipped, retry: 'permanent', progress: 'refused' };
}

/**
 * Whether an item starts a run: it is open, and it changed after the feed was created, so a new feed stores the history it sweeps without starting runs for it; both feeders version an item by its updated time, and a version that is not a time starts none.
 * @param feed The claimed feed.
 * @param item The item.
 * @returns Whether to start a run.
 */
export function wakes(
  feed: Pick<ClaimedFeed, 'created_at'>,
  item: Pick<FeedItem, 'state' | 'version'>,
): boolean {
  return item.state === 'open' && Date.parse(item.version) > feed.created_at.getTime();
}

/**
 * Whether an item cancels the runs of its card: it is closed, and it changed after the feed was created, so a new feed's sweep of old closed cards cancels nothing.
 * @param feed The claimed feed.
 * @param item The item.
 * @returns Whether to cancel its runs.
 */
export function closes(feed: ClaimedFeed, item: Pick<FeedItem, 'state' | 'version'>): boolean {
  return item.state !== 'open' && Date.parse(item.version) > feed.created_at.getTime();
}

/**
 * Cleans and bounds the comments and links a feeder gave an item.
 * @param raw The item as the feeder read it.
 * @returns The item's comments and links, none when the feeder gave none.
 */
function contextOf(raw: FeedItem): Pick<StoredItem, 'comments' | 'links'> {
  return {
    comments: (raw.comments ?? [])
      .slice(0, contextItems)
      .map((text) => clipBytes(clean(text), commentBytes)),
    links: (raw.links ?? [])
      .slice(0, contextItems)
      .map((link) => clipBytes(clean(link), linkBytes)),
  };
}

/**
 * Cleans and bounds the stable keys of the findings a feeder gave an item, each once.
 * @param raw The item as the feeder read it.
 * @returns The keys, none when the feeder gave none.
 */
function findingsOf(raw: FeedItem): readonly string[] {
  const keys = (raw.findings ?? []).map((key) => clipBytes(clean(key), findingBytes));
  return [...new Set(keys)].filter((key) => key !== '').slice(0, findingLimit);
}

/**
 * Cleans the fix targets a feeder gave an item, each once, all or none: a blank or too long target, or more than the bound, leaves the item none, since a run that fixes only some of them must not take it.
 * @param raw The item as the feeder read it.
 * @returns The targets, none when the feeder gave none or any one does not fit.
 */
function targetsOf(raw: FeedItem): readonly string[] {
  const targets = [...new Set((raw.targets ?? []).map(clean))];
  const fits = targets.every(
    (target) => target.trim() !== '' && clipBytes(target, findingBytes) === target,
  );
  return fits && targets.length <= findingLimit ? targets : [];
}

/**
 * Cleans the repository paths a feeder says a finding names, each once, leaving out a blank one and one too long to keep whole, since a cut path would name a wider folder than the finding does.
 * @param raw The item as the feeder read it.
 * @returns The places, none when the feeder gave none.
 */
function placesOf(raw: FeedItem): readonly string[] {
  const places = [...new Set((raw.places ?? []).map(clean))];
  return places
    .filter((place) => place.trim() !== '' && clipBytes(place, findingBytes) === place)
    .slice(0, findingLimit);
}

/**
 * Cleans and bounds the request a feeder named for an item, and names none when nothing is left, so such an item runs again as one without a request does.
 * @param named The request as the feeder named it, if it did.
 * @returns The item's request, or nothing.
 */
function requestOf(named: string | undefined): Pick<StoredItem, 'request'> {
  const request = clipBytes(clean(named ?? ''), requestBytes);
  return request === '' ? {} : { request };
}

/**
 * Whose request the item is, as a run carries it: their name and address cleaned and bounded, and nobody when no name is left.
 * @param item The item.
 * @returns The run's requestedBy, or nothing.
 */
function requestedOf(item: StoredItem) {
  const person = item.requestedBy;
  if (person === undefined) return {};
  const name = clipBytes(clean(person.name), 200);
  if (name.trim() === '') return {};
  const email = person.email === undefined ? undefined : clipBytes(clean(person.email), 320);
  return { requestedBy: { name, ...(email === undefined ? {} : { email }) } };
}

/**
 * Cleans the fix versions a feeder gave an item: each kept only for one of the item's cleaned fix targets and when it fits the bound, none when no version is left.
 * @param raw The item as the feeder read it.
 * @param targets The item's cleaned fix targets.
 * @returns The fix versions, none when none is left.
 */
function fixVersionsOf(raw: FeedItem, targets: readonly string[]): Pick<StoredItem, 'fixVersions'> {
  const kept = Object.entries(raw.fixVersions ?? {})
    .map(([target, version]) => [clean(target), clean(version).trim()] as const)
    .filter(
      ([target, version]) => targets.includes(target) && version !== '' && version.length <= 100,
    );
  return kept.length === 0 ? {} : { fixVersions: Object.fromEntries(kept) };
}

/**
 * The person the item belongs to, as a run carries it: their name cleaned and bounded, and nobody when no name is left.
 * @param item The item.
 * @returns The run's owner, or nothing.
 */
function ownerOf(item: StoredItem) {
  if (item.owner === undefined) return {};
  const name = clipBytes(clean(item.owner.name), 200);
  return name.trim() === '' ? {} : { owner: { name, role: item.owner.role } };
}

/** The card a feeder run carries in its input, so a workflow's input schema can be checked against every key the feed may store. */
export type RunItem = ReturnType<typeof itemInput>;

/**
 * The item as a run carries it, its text plain stored text, with its short key, whose request it is, whom it belongs to, its findings and fix targets, the version that ends the finding for each fix target that has one, whether a fix exists and the paths the finding names, comments, links and the request that asked for the run when the feeder gave them, so a run of an item with none carries the shape it had before they existed.
 * @param item The item, its text clipped.
 * @returns The run's copy of the item.
 */
export function itemInput(item: StoredItem) {
  return {
    upstreamId: item.upstreamId,
    ...(item.key === undefined ? {} : { key: clipBytes(clean(item.key), 100) }),
    version: item.version,
    authorId: item.author.id,
    title: item.title,
    body: item.body,
    labels: [...item.labels],
    url: item.url,
    state: item.state,
    ...seenOf(item),
    ...requestedOf(item),
    ...ownerOf(item),
    ...(item.findings === undefined || item.findings.length === 0
      ? {}
      : { findings: [...item.findings] }),
    ...(item.targets === undefined || item.targets.length === 0
      ? {}
      : { targets: [...item.targets] }),
    ...(item.fixVersions === undefined ? {} : { fixVersions: { ...item.fixVersions } }),
    ...(item.fixable === undefined ? {} : { fixable: item.fixable }),
    ...(item.places === undefined || item.places.length === 0 ? {} : { places: [...item.places] }),
    ...(item.comments.length === 0 ? {} : { comments: [...item.comments] }),
    ...(item.links.length === 0 ? {} : { links: [...item.links] }),
    ...(item.request === undefined ? {} : { request: item.request }),
  };
}

/**
 * Cleans and bounds the text of an item a feeder read, as it is stored and as its run carries it; a title that arrived as JSON becomes a short readable summary, and the original leads the body.
 * @param raw The item as the feeder read it.
 * @returns The item, its text cleaned and clipped.
 */
export function cleanedOf(raw: FeedItem): StoredItem {
  const { request, fixVersions: _fixVersions, ...rest } = raw;
  const targets = targetsOf(raw);
  const text = cleanedText(raw.title, raw.body);
  return {
    ...rest,
    title: text.title,
    body: text.body,
    labels: raw.labels.map(clean),
    findings: findingsOf(raw),
    targets,
    ...fixVersionsOf(raw, targets),
    places: placesOf(raw),
    ...requestOf(request),
    ...contextOf(raw),
  };
}

/**
 * Reads what Edgar recorded of a card it filed, by the card's id alone, so a card filed through one mount is known on every mount that reads it.
 * @param open The transaction.
 * @param card The item's upstream id.
 * @returns Whether it tracks an incident, or undefined for a card Edgar never filed.
 */
export async function filedOf(
  open: DatabaseTransaction,
  card: string,
): Promise<FiledRecord | undefined> {
  const found = await open
    .selectFrom('filed_cards')
    .select(sql<boolean>`bool_or(fingerprint IS NOT NULL)`.as('incident'))
    .where('card', '=', card)
    .having(sql<boolean>`count(*) > 0`)
    .executeTakeFirst();
  return found === undefined ? undefined : { incident: found.incident };
}

/**
 * Stores one version of an item under a feed, once, with what it says of a sighting.
 * @param open The transaction.
 * @param feed The feed that read it.
 * @param item The item, its text cleaned.
 * @param trust Whether its author is on the team.
 * @returns The new row's id, or undefined when that version is stored already.
 */
export async function insertItem(
  open: DatabaseTransaction,
  feed: Pick<PolledFeed, 'feed_id'>,
  item: StoredItem,
  trust: Trust,
): Promise<{ readonly id: string } | undefined> {
  return open
    .insertInto('feed_items')
    .values({
      feed_id: feed.feed_id,
      upstream_id: item.upstreamId,
      upstream_version: item.version,
      author_id: item.author.id,
      trust,
      title: item.title,
      body: item.body,
      state: item.state,
      assigned_to_edgar: item.assignedToEdgar === true,
      assignee_email: item.assigneeEmail?.toLowerCase() ?? null,
      ...sightingOf(item),
    })
    .onConflict((conflict) =>
      conflict.columns(['feed_id', 'upstream_id', 'upstream_version']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
}
