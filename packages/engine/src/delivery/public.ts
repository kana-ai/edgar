import type {
  BodyEdit,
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
} from '@edgar/core';

/** A tracker key such as ABC-123: a capital, up to nine more capitals or digits, a hyphen and a number; a standard name of that shape, such as UTF-8, SHA-256, an ISO or RFC number or a security advisory's id, is no key. */
const key = /\b(?!(?:UTF|SHA|ISO|RFC|CVE|GHSA)-)[A-Z][A-Z0-9]{1,9}-\d+\b/;

/** What the scrubber decides on, in one pass: a markdown link with its label and address, a bare link, or a key outside any link. */
const piece = new RegExp(
  `\\[([^\\]\\n]*)\\]\\((https?://[^\\s)]+)\\)|(https?://[^\\s<>"'\`)\\]]+)|${key.source}`,
  'g',
);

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
 * @returns True when the link must not be posted.
 */
function foreign(link: string, hosts: LinkHosts): boolean {
  const host = URL.parse(link)?.hostname ?? '';
  if (onHost(host, hosts.own)) return false;
  return onHost(host, hosts.others) || key.test(link);
}

/**
 * Drops from prose posted on a forge every tracker key and every link to another mount's card: a key goes without a trace, a bare link with it, and a markdown link to such a card keeps only its label. A link on the mount's own host stays whole, keys in it included, and so does a forge's own reference, such as owner/name#12.
 * shortcut: a forge's own cards never take a key's shape, so every key goes; let a mount declare its key prefixes if a forge ever names its cards with keys.
 * @param text Prose with no fenced code block.
 * @param hosts The link hosts of the mount it is posted on.
 * @returns The prose with each such key and link removed, its lines kept.
 */
function publicProse(text: string, hosts: LinkHosts): string {
  return text.replace(
    piece,
    (_whole, label: string | undefined, linked: string | undefined, bare: string | undefined) => {
      if (linked !== undefined) {
        const shown = publicProse(label ?? '', hosts);
        return foreign(linked, hosts) ? shown : `[${shown}](${linked})`;
      }
      if (bare === undefined) return '';
      const link = bare.replace(/[.,;:!?]+$/, '');
      return foreign(link, hosts) ? bare.slice(link.length) : bare;
    },
  );
}

/**
 * Drops from text posted to a public repository every tracker key and every link to another mount's card, as `publicProse` does, outside fenced code blocks: code a session writes, such as a suggestion, is never changed.
 * @param text The text.
 * @param hosts The link hosts of the mount it is posted on.
 * @returns The text with each such key and link removed outside its code blocks.
 */
export function publicText(text: string, hosts: LinkHosts): string {
  return text
    .split(fenced)
    .map((part, index) => (index % 2 === 1 ? part : publicProse(part, hosts)))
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
 * Tells whether the forge says a repository is private, asking it again once its last answer is older than `visibilityLife`; a repository not known, a forge that cannot tell and an answer that failed all count as public, so the scrub fails closed.
 * @param forge The forge.
 * @param known The answers so far, by repository.
 * @param repository The repository, when known.
 * @param signal Stops the call.
 * @returns True only when the forge says the repository is private.
 */
async function privateRepository(
  forge: Forge,
  known: Map<string, Visibility>,
  repository: RepositoryName | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  if (repository === undefined || forge.repositoryPrivate === undefined) return false;
  const kept = known.get(repository);
  if (kept !== undefined && Date.now() - kept.at < visibilityLife) return kept.private;
  const asked = await forge.repositoryPrivate(repository, signal);
  if (!asked.ok) return false;
  known.set(repository, { private: asked.value, at: Date.now() });
  return asked.value;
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
 * Builds the scrubber of one forge mount: text to a repository the forge says is private passes whole, as a private repository's pull request names its card on purpose; text to any other repository, public or unknown, drops what `publicText` drops.
 * @param forge The forge, which tells a repository's visibility and an item's repository.
 * @param hosts The link hosts of the forge's mount.
 * @returns The scrubber.
 */
export function scrubberOf(forge: Forge, hosts: LinkHosts): Scrubber {
  const known = new Map<string, Visibility>();
  return {
    to: async (repository, signal) =>
      (await privateRepository(forge, known, repository, signal))
        ? whole
        : (text) => publicText(text, hosts),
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
 * Wraps the tracker of a mount that is also a forge, such as its issues, so every comment it posts to a repository that is not known to be private drops the keys and links `publicText` drops; its other writes carry no free text.
 * @param tracker The tracker.
 * @param scrubber The mount's scrubber.
 * @returns The tracker, posting only scrubbed comments to a public or unknown repository.
 */
export function publicTracker(tracker: Tracker, scrubber: Scrubber): Tracker {
  return {
    ...tracker,
    write: async (write, signal) => {
      if (!write.slot.startsWith('comment:')) return tracker.write(write, signal);
      const scrub = await scrubber.to(scrubber.repositoryOf(write.target), signal);
      return tracker.write({ ...write, desired: scrub(write.desired) }, signal);
    },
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
