import type {
  BodyEdit,
  CardRequest,
  CommitRequest,
  ExtensionMount,
  Feeder,
  Forge,
  NoteReplies,
  NoteReply,
  RepositoryName,
  ReviewDismissal,
  ReviewRequest,
  Tracker,
  UpstreamId,
} from '@edgar/core';
import { pause } from '../scheduler/wake';

/** Any text of a tracker key's shape, such as ABC-123, apart from standard names of that shape, such as UTF-8, SHA-256, an ISO or RFC number or a security advisory's id: what a write drops when the key prefixes of a tracker could not be read, so it fails closed. */
const anyKey = /\b(?!(?:UTF|SHA|ISO|RFC|CVE|GHSA)-)[A-Z][A-Z0-9]{1,9}-\d+\b/;

/** A key prefix a tracker may declare: a capital, then up to nine capitals or digits. */
const prefixShape = /^[A-Z][A-Z0-9]{0,9}$/;

/** A markdown link with its label and address, or a bare link: what the scrubber decides on beside keys. */
const links = `\\[([^\\]\\n]*)\\]\\((https?://[^\\s)]+)\\)|(https?://[^\\s<>"'\`)\\]]+)`;

/** How long a tracker's list of key prefixes holds before it is read again, so a team made later is known within the hour: 1 hour. */
const keysLife = 60 * 60 * 1000;

/** How long a failed lookup of a repository's visibility waits before its one retry, when the forge says retrying can help. */
const retryPause = 200;

/** A fenced code block, which the scrubber leaves as it is, since a suggestion or a quoted file must stay exactly as written. */
const fenced = /(```[\s\S]*?```)/;

/** How long the forge's word that a repository is private or public holds before it is asked again: 10 minutes. */
const visibilityLife = 10 * 60 * 1000;

/** The hostnames links are on, as text posted on one mount reads them: its own, whose links it keeps, and those of the workspace's other mounts, whose links it drops. */
export interface LinkHosts {
  readonly own: readonly string[];
  readonly others: readonly string[];
}

/**
 * Reads the link hosts of text posted on one mount from every mount's declared `links`: the mount's own, and every other mount's that is not also its own.
 * @param mounts The workspace's mounts.
 * @param to The mount the text is posted on.
 * @returns The hosts.
 */
export function linkHostsOf(mounts: readonly ExtensionMount[], to: string): LinkHosts {
  const own = mounts.find((mount) => mount.mountId === to)?.definition.links ?? [];
  const others = mounts
    .flatMap((mount) => mount.definition.links ?? [])
    .filter((host) => !own.includes(host));
  return { own, others: [...new Set(others)] };
}

/**
 * Tells whether a hostname is one a mount declares: the same name, or under a `*.` name by one or more labels.
 * @param host The link's hostname.
 * @param declared The declared hostnames.
 * @returns True when one of them names it.
 */
function onHost(host: string, declared: readonly string[]): boolean {
  return declared.some((name) =>
    name.startsWith('*.') ? host.endsWith(name.slice(1)) : host === name,
  );
}

/**
 * Tells whether a link names a card of another mount: a link on another mount's host, or one that holds a key, unless it is on the mount's own host.
 * @param link The link.
 * @param hosts The link hosts.
 * @param key The keys the write drops, if any.
 * @returns True when the link must not be posted.
 */
function foreign(link: string, hosts: LinkHosts, key: RegExp | undefined): boolean {
  const host = URL.parse(link)?.hostname ?? '';
  if (onHost(host, hosts.own)) return false;
  return onHost(host, hosts.others) || (key?.test(link) ?? false);
}

/**
 * Builds the pattern of the keys a write drops: those of the declared prefixes, none when no tracker declares one.
 * @param prefixes The key prefixes the workspace's other trackers declare.
 * @returns The pattern, or undefined when no key is dropped.
 */
export function keyPattern(prefixes: readonly string[]): RegExp | undefined {
  const declared = [...new Set(prefixes)].filter((prefix) => prefixShape.test(prefix));
  return declared.length === 0 ? undefined : new RegExp(`\\b(?:${declared.join('|')})-\\d+\\b`);
}

/**
 * Drops from prose posted on a forge every key of another tracker and every link to another mount's card: a key goes without a trace, inline code included, a bare link with it, and a markdown link to such a card keeps only its label. A link on the mount's own host stays whole, keys in it included, and so does a forge's own reference, such as owner/name#12, and any text of a key's shape no tracker declares, such as AES-256.
 * @param text Prose with no fenced code block.
 * @param hosts The link hosts of the mount it is posted on.
 * @param key The keys the write drops, if any.
 * @returns The prose with each such key and link removed, its lines kept.
 */
function publicProse(text: string, hosts: LinkHosts, key: RegExp | undefined): string {
  const piece = new RegExp(key === undefined ? links : `${links}|${key.source}`, 'g');
  return text.replace(
    piece,
    (_whole, label: string | undefined, linked: string | undefined, bare: string | undefined) => {
      if (linked !== undefined) {
        const shown = publicProse(label ?? '', hosts, key);
        return foreign(linked, hosts, key) ? shown : `[${shown}](${linked})`;
      }
      if (bare === undefined) return '';
      const link = bare.replace(/[.,;:!?]+$/, '');
      return foreign(link, hosts, key) ? bare.slice(link.length) : bare;
    },
  );
}

/**
 * Drops from text posted to a public repository every tracker key and every link to another mount's card, as `publicProse` does, outside fenced code blocks: code a session writes, such as a suggestion, is never changed.
 * @param text The text.
 * @param hosts The link hosts of the mount it is posted on.
 * @param key The keys the write drops, if any.
 * @returns The text with each such key and link removed outside its code blocks.
 */
export function publicText(text: string, hosts: LinkHosts, key: RegExp | undefined): string {
  return text
    .split(fenced)
    .map((part, index) => (index % 2 === 1 ? part : publicProse(part, hosts, key)))
    .join('');
}

/** Turns text into what may be posted to one repository. */
type Scrub = (text: string) => string;

/** How text posted on one forge mount is scrubbed, by the repository it goes to: `to` gives the scrub for a repository, and `repositoryOf` the repository one of the mount's items lives in. */
export interface Scrubber {
  readonly to: (repository: RepositoryName | undefined, signal: AbortSignal) => Promise<Scrub>;
  readonly repositoryOf: (item: string) => RepositoryName | undefined;
}

/** The forge's last word on a repository's visibility, and when it was given. */
interface Visibility {
  readonly private: boolean;
  readonly at: number;
}

/**
 * Asks the forge whether a repository is private, once more after a short pause when its failure says retrying can help; a permanent failure is not asked again.
 * @param ask The forge's lookup.
 * @param repository The repository.
 * @param signal Stops the calls and the pause.
 * @returns The forge's answer, or undefined when it gave none.
 */
async function visibilityOf(
  ask: NonNullable<Forge['repositoryPrivate']>,
  repository: RepositoryName,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const first = await ask(repository, signal);
  if (first.ok) return first.value;
  if (first.error.retry !== 'temporary' || signal.aborted) return undefined;
  await pause(retryPause, signal);
  const second = await ask(repository, signal);
  return second.ok ? second.value : undefined;
}

/**
 * Tells whether the forge says a repository is private, asking it again once its last answer is older than `visibilityLife`; a repository not known, a forge that cannot tell and an answer that failed all count as public, so the scrub fails closed, and a failure is never kept, so the next write asks again.
 * @param forge The forge.
 * @param kept The answers so far and the clock.
 * @param repository The repository, when known.
 * @param signal Stops the call.
 * @returns True only when the forge says the repository is private.
 */
async function privateRepository(
  forge: Forge,
  kept: Kept,
  repository: RepositoryName | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  if (repository === undefined || forge.repositoryPrivate === undefined) return false;
  const known = kept.visibility.get(repository);
  if (known !== undefined && kept.now() - known.at < visibilityLife) return known.private;
  const asked = await visibilityOf(forge.repositoryPrivate, repository, signal);
  if (asked === undefined) return false;
  kept.visibility.set(repository, { private: asked, at: kept.now() });
  return asked;
}

/** How a workspace's other trackers tell the key prefixes of their cards, each asked once its answer is needed. */
export type KeySource = Tracker['keyPrefixes'];

/** A tracker's last good list of key prefixes, and when it was read. */
interface Prefixes {
  readonly prefixes: readonly string[];
  readonly at: number;
}

/** What one forge mount's scrubber keeps between writes: the forge's word on each repository, each tracker's last good prefixes, and the clock both are aged by. */
interface Kept {
  readonly visibility: Map<string, Visibility>;
  readonly prefixes: Map<KeySource, Prefixes>;
  readonly now: () => number;
}

/**
 * Reads one tracker's key prefixes: its last good list while younger than `keysLife`, else a fresh read; a failed read keeps the last good list, never a shorter one, and is never kept, so the next write reads again.
 * @param source The tracker's lookup.
 * @param kept The lists so far and the clock.
 * @param signal Stops the lookup.
 * @returns The prefixes, or undefined when no read ever succeeded.
 */
async function prefixesOf(
  source: KeySource,
  kept: Kept,
  signal: AbortSignal,
): Promise<readonly string[] | undefined> {
  const known = kept.prefixes.get(source);
  if (known !== undefined && kept.now() - known.at < keysLife) return known.prefixes;
  const asked = await source(signal);
  if (!asked.ok) return known?.prefixes;
  kept.prefixes.set(source, { prefixes: asked.value, at: kept.now() });
  return asked.value;
}

/** What a tracker answered for a card an item names by its key: the card's id, short key and link, `missing` when the tracker has no such card, or `unread` when the read failed, so nothing is filed for it. */
export type CardName =
  | { readonly kind: 'found'; readonly id: UpstreamId; readonly key: string; readonly url: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unread' };

/** How each tracker mount's cards are named by key: the pattern of its card keys, `unread` when its prefixes were never read, undefined when it declares none or finds no card by its key; the card a key names; and the answer the hour already holds for a key, asking nothing. */
export interface CardNames {
  readonly keys: (tracker: string, signal: AbortSignal) => Promise<RegExp | 'unread' | undefined>;
  readonly card: (tracker: string, key: string, signal: AbortSignal) => Promise<CardName>;
  readonly known: (tracker: string, key: string) => CardName | undefined;
}

/** What card names read of a tracker: its key prefixes and how it finds a card by its key. */
export type NamingTracker = Pick<Tracker, 'keyPrefixes' | 'cardOf'>;

/**
 * Builds the reader of each tracker mount's card names: its key pattern, from the prefixes its tracker declares, each list kept for an hour and a failed read keeping the last good one, as the scrubber reads them; and the card a key names, the tracker's answer kept for an hour, a failed read never kept.
 * @param trackers Each tracker mount's tracker, by mount id.
 * @param now The clock the kept lists are aged by.
 * @returns The reader.
 */
export function cardNamesOf(
  trackers: ReadonlyMap<string, NamingTracker>,
  now: () => number = Date.now,
): CardNames {
  const kept: Kept = { visibility: new Map(), prefixes: new Map(), now };
  const answers = new Map<string, { readonly name: CardName; readonly at: number }>();
  const known = (mount: string, key: string) => {
    const answer = answers.get(`${mount}:${key}`);
    return answer !== undefined && now() - answer.at < keysLife ? answer.name : undefined;
  };
  return {
    keys: async (mount, signal) => {
      const tracker = trackers.get(mount);
      if (tracker?.cardOf === undefined) return undefined;
      const prefixes = await prefixesOf(tracker.keyPrefixes, kept, signal);
      return prefixes === undefined ? 'unread' : keyPattern(prefixes);
    },
    card: async (mount, key, signal) => {
      const cardOf = trackers.get(mount)?.cardOf;
      if (cardOf === undefined) return { kind: 'missing' };
      const kept = known(mount, key);
      if (kept !== undefined) return kept;
      const found = await cardOf(key, signal);
      if (!found.ok) return { kind: 'unread' };
      const name: CardName =
        found.value === undefined ? { kind: 'missing' } : { kind: 'found', ...found.value };
      answers.set(`${mount}:${key}`, { name, at: now() });
      return name;
    },
    known: (mount, key) =>
      trackers.get(mount)?.cardOf === undefined ? undefined : known(mount, key),
  };
}

/**
 * Reads the keys a write to a public or unknown repository drops: those of the prefixes every other tracker declares; when a tracker never answered, any text of a key's shape for this one write, and the next write asks again.
 * @param sources The other trackers' prefix lookups.
 * @param kept The lists so far and the clock.
 * @param signal Stops the lookups.
 * @returns The pattern of the keys to drop, or undefined when none is declared.
 */
async function keysOf(
  sources: readonly KeySource[],
  kept: Kept,
  signal: AbortSignal,
): Promise<RegExp | undefined> {
  const read = await Promise.all(sources.map((source) => prefixesOf(source, kept, signal)));
  if (read.some((prefixes) => prefixes === undefined)) return anyKey;
  return keyPattern(read.flatMap((prefixes) => prefixes ?? []));
}

/**
 * Text as it is posted to a private repository, unchanged.
 * @param text The text.
 * @returns The same text.
 */
function whole(text: string): string {
  return text;
}

/**
 * Builds the scrubber of one forge mount: text to a repository the forge says is private passes whole, as a private repository's pull request names its card on purpose; text to any other repository, public or unknown, drops what `publicText` drops, with the keys the other trackers declare.
 * @param forge The forge, which tells a repository's visibility and an item's repository.
 * @param hosts The link hosts of the forge's mount.
 * @param sources How the workspace's other trackers tell their key prefixes.
 * @param now The clock the kept answers are aged by.
 * @returns The scrubber.
 */
export function scrubberOf(
  forge: Forge,
  hosts: LinkHosts,
  sources: readonly KeySource[],
  now: () => number = Date.now,
): Scrubber {
  const kept: Kept = { visibility: new Map(), prefixes: new Map(), now };
  return {
    to: async (repository, signal) => {
      if (await privateRepository(forge, kept, repository, signal)) return whole;
      const key = await keysOf(sources, kept, signal);
      return (text) => publicText(text, hosts, key);
    },
    repositoryOf: (item) => forge.repositoryOf?.(item),
  };
}

/**
 * Scrubs a commit's message and the message of each commit laid under it; the files, code a session wrote, are never changed.
 * @param request The commit.
 * @param scrub The scrub for its repository.
 * @returns The commit with every message scrubbed.
 */
function publicCommit(request: CommitRequest, scrub: Scrub): CommitRequest {
  const history = request.history?.map((each) => ({ ...each, message: scrub(each.message) }));
  return {
    ...request,
    message: scrub(request.message),
    ...(history === undefined ? {} : { history }),
  };
}

/**
 * Scrubs a review's text and each note's, leaving the suggested code as it is, since a suggestion replaces code lines exactly as a commit's files do.
 * @param request The review.
 * @param scrub The scrub for its repository.
 * @returns The review with its text scrubbed.
 */
function publicReview(request: ReviewRequest, scrub: Scrub): ReviewRequest {
  return {
    ...request,
    body: scrub(request.body),
    notes: request.notes.map((note) => ({ ...note, body: scrub(note.body) })),
  };
}

/**
 * Wraps the optional writes of a forge that post text on a pull request outside a review: a body edit and a review's withdrawal.
 * @param forge The forge.
 * @param scrubber The mount's scrubber.
 * @returns The writes the forge has, each scrubbing its text first.
 */
function publicPullWrites(
  forge: Forge,
  scrubber: Scrubber,
): Pick<Forge, 'editBody' | 'dismissReview'> {
  const { editBody, dismissReview } = forge;
  return {
    ...(editBody === undefined
      ? {}
      : {
          editBody: async (edit: BodyEdit, signal: AbortSignal) => {
            const scrub = await scrubber.to(edit.repository, signal);
            return editBody({ ...edit, body: scrub(edit.body) }, signal);
          },
        }),
    ...(dismissReview === undefined
      ? {}
      : {
          dismissReview: async (dismissal: ReviewDismissal, signal: AbortSignal) => {
            const scrub = await scrubber.to(dismissal.repository, signal);
            return dismissReview({ ...dismissal, message: scrub(dismissal.message) }, signal);
          },
        }),
  };
}

/**
 * Wraps the optional review writes of a forge: a review with its notes, and replies in note threads, alone or several at once.
 * @param forge The forge.
 * @param scrubber The mount's scrubber.
 * @returns The writes the forge has, each scrubbing its text first.
 */
function publicReviewWrites(
  forge: Forge,
  scrubber: Scrubber,
): Pick<Forge, 'review' | 'replyNote' | 'replyNotes'> {
  const { review, replyNote, replyNotes } = forge;
  return {
    ...(review === undefined
      ? {}
      : {
          review: async (request: ReviewRequest, signal: AbortSignal) =>
            review(publicReview(request, await scrubber.to(request.repository, signal)), signal),
        }),
    ...(replyNote === undefined
      ? {}
      : {
          replyNote: async (reply: NoteReply, signal: AbortSignal) => {
            const scrub = await scrubber.to(reply.repository, signal);
            return replyNote({ ...reply, body: scrub(reply.body) }, signal);
          },
        }),
    ...(replyNotes === undefined
      ? {}
      : {
          replyNotes: async (batch: NoteReplies, signal: AbortSignal) => {
            const scrub = await scrubber.to(batch.repository, signal);
            const replies = batch.replies.map((each) => ({ ...each, body: scrub(each.body) }));
            return replyNotes({ ...batch, replies }, signal);
          },
        }),
  };
}

/**
 * Wraps a forge so every text it posts to a repository that is not known to be private, a commit's message, a pull request's title and body, a review and its notes, a reply in a note's thread and a review's withdrawal, drops the keys and links `publicText` drops, whoever wrote it; one wrapper where the forge is built, so no caller can post around it.
 * @param forge The forge.
 * @param scrubber The mount's scrubber.
 * @returns The forge, posting only scrubbed text to a public or unknown repository.
 */
export function publicForge(forge: Forge, scrubber: Scrubber): Forge {
  return {
    ...forge,
    commit: async (request, signal) =>
      forge.commit(publicCommit(request, await scrubber.to(request.repository, signal)), signal),
    openDraft: async (request, signal) => {
      const scrub = await scrubber.to(request.repository, signal);
      return forge.openDraft(
        { ...request, title: scrub(request.title), body: scrub(request.body) },
        signal,
      );
    },
    ...publicPullWrites(forge, scrubber),
    ...publicReviewWrites(forge, scrubber),
  };
}

/**
 * Scrubs a card to file: its title, kept non-empty, and its body.
 * @param card The card.
 * @param scrub The scrub for where it is filed.
 * @returns The card with its text scrubbed.
 */
function publicCard(card: CardRequest, scrub: Scrub): CardRequest {
  return {
    ...card,
    title: scrub(card.title).trim() || 'A card EDGAR filed',
    body: scrub(card.body),
  };
}

/**
 * Wraps the tracker of a mount that is also a forge, such as its issues, so every comment it posts and every card it files, which an owed `file` write reaches through `file`, in a repository that is not known to be private, drops the keys and links `publicText` drops; its other writes carry no free text.
 * @param tracker The tracker.
 * @param scrubber The mount's scrubber.
 * @returns The tracker, posting only scrubbed text to a public or unknown repository.
 */
export function publicTracker(tracker: Tracker, scrubber: Scrubber): Tracker {
  const { file } = tracker;
  return {
    ...tracker,
    write: async (write, signal) => {
      if (!write.slot.startsWith('comment:')) return tracker.write(write, signal);
      const scrub = await scrubber.to(scrubber.repositoryOf(write.target), signal);
      return tracker.write({ ...write, desired: scrub(write.desired) }, signal);
    },
    ...(file === undefined
      ? {}
      : {
          file: async (card: CardRequest, signal: AbortSignal) =>
            file(publicCard(card, await scrubber.to(undefined, signal)), signal),
        }),
  };
}

/**
 * Wraps the feeder of a mount that is also a forge, such as its security alerts, so the note a finding is closed with, which a public repository shows, drops the keys and links `publicText` drops unless the repository is known to be private.
 * @param feeder The feeder.
 * @param scrubber The mount's scrubber.
 * @returns The feeder, closing findings only with scrubbed notes in a public or unknown repository.
 */
export function publicFeeder(feeder: Feeder, scrubber: Scrubber): Feeder {
  const { silence } = feeder;
  if (silence === undefined) return feeder;
  return {
    ...feeder,
    silence: async (closing, signal) => {
      const scrub = await scrubber.to(scrubber.repositoryOf(closing.upstreamId), signal);
      return silence({ ...closing, note: scrub(closing.note) }, signal);
    },
  };
}
