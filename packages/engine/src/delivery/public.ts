import type {
  CommitRequest,
  ExtensionMount,
  Forge,
  NoteReplies,
  NoteReply,
  ReviewDismissal,
  ReviewRequest,
  BodyEdit,
  Tracker,
} from '@edgar/core';

/** A tracker key such as ABC-123: a capital, up to nine more capitals or digits, a hyphen and a number; a standard name of that shape, such as UTF-8, SHA-256, an ISO or RFC number or a security advisory's id, is no key. */
const key = /\b(?!(?:UTF|SHA|ISO|RFC|CVE|GHSA)-)[A-Z][A-Z0-9]{1,9}-\d+\b/;

/** What the scrubber decides on, in one pass: a markdown link with its label and address, a bare link, or a key outside any link. */
const piece = new RegExp(
  `\\[([^\\]\\n]*)\\]\\((https?://[^\\s)]+)\\)|(https?://[^\\s<>"'\`)\\]]+)|${key.source}`,
  'g',
);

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
 * Drops from text posted on a forge every tracker key and every link to another mount's card, as nothing of another mount's cards may reach a forge: a key goes without a trace, a bare link with it, and a markdown link to such a card keeps only its label. A link on the mount's own host stays whole, keys in it included, and so does a forge's own reference, such as owner/name#12.
 * shortcut: a forge's own cards never take a key's shape, so every key goes; let a mount declare its key prefixes if a forge ever names its cards with keys.
 * @param text The text.
 * @param hosts The link hosts of the mount it is posted on.
 * @returns The text with each such key and link removed, its lines kept.
 */
export function publicText(text: string, hosts: LinkHosts): string {
  return text.replace(
    piece,
    (_whole, label: string | undefined, linked: string | undefined, bare: string | undefined) => {
      if (linked !== undefined) {
        const shown = publicText(label ?? '', hosts);
        return foreign(linked, hosts) ? shown : `[${shown}](${linked})`;
      }
      if (bare === undefined) return '';
      const link = bare.replace(/[.,;:!?]+$/, '');
      return foreign(link, hosts) ? bare.slice(link.length) : bare;
    },
  );
}

/**
 * Scrubs a commit's message and the message of each commit laid under it.
 * @param request The commit.
 * @param hosts The link hosts of the forge's mount.
 * @returns The commit with every message scrubbed.
 */
function publicCommit(request: CommitRequest, hosts: LinkHosts): CommitRequest {
  const history = request.history?.map((each) => ({
    ...each,
    message: publicText(each.message, hosts),
  }));
  return {
    ...request,
    message: publicText(request.message, hosts),
    ...(history === undefined ? {} : { history }),
  };
}

/**
 * Scrubs a review's text and each note's, leaving the suggested code as it is, since a suggestion replaces code lines exactly as a commit's files do.
 * @param request The review.
 * @param hosts The link hosts of the forge's mount.
 * @returns The review with its text scrubbed.
 */
function publicReview(request: ReviewRequest, hosts: LinkHosts): ReviewRequest {
  return {
    ...request,
    body: publicText(request.body, hosts),
    notes: request.notes.map((note) => ({ ...note, body: publicText(note.body, hosts) })),
  };
}

/**
 * Wraps the optional writes of a forge that post text on a pull request: a body edit, a review, replies in note threads and a review's withdrawal.
 * @param forge The forge.
 * @param hosts The link hosts of the forge's mount.
 * @returns The writes the forge has, each scrubbing its text first.
 */
function publicWrites(
  forge: Forge,
  hosts: LinkHosts,
): Pick<Forge, 'editBody' | 'review' | 'replyNote' | 'replyNotes' | 'dismissReview'> {
  const { editBody, review, replyNote, replyNotes, dismissReview } = forge;
  return {
    ...(editBody === undefined
      ? {}
      : {
          editBody: (edit: BodyEdit, signal: AbortSignal) =>
            editBody({ ...edit, body: publicText(edit.body, hosts) }, signal),
        }),
    ...(review === undefined
      ? {}
      : {
          review: (request: ReviewRequest, signal: AbortSignal) =>
            review(publicReview(request, hosts), signal),
        }),
    ...(replyNote === undefined
      ? {}
      : {
          replyNote: (reply: NoteReply, signal: AbortSignal) =>
            replyNote({ ...reply, body: publicText(reply.body, hosts) }, signal),
        }),
    ...(replyNotes === undefined
      ? {}
      : {
          replyNotes: (batch: NoteReplies, signal: AbortSignal) =>
            replyNotes(
              {
                ...batch,
                replies: batch.replies.map((each) => ({
                  ...each,
                  body: publicText(each.body, hosts),
                })),
              },
              signal,
            ),
        }),
    ...(dismissReview === undefined
      ? {}
      : {
          dismissReview: (dismissal: ReviewDismissal, signal: AbortSignal) =>
            dismissReview({ ...dismissal, message: publicText(dismissal.message, hosts) }, signal),
        }),
  };
}

/**
 * Wraps a forge so every text it posts, a commit's message, a pull request's title and body, a review and its notes, a reply in a note's thread and a review's withdrawal, drops the keys and links `publicText` drops, whoever wrote it; one wrapper where the forge is built, so no caller can post around it.
 * @param forge The forge.
 * @param hosts The link hosts of the forge's mount.
 * @returns The forge, posting only scrubbed text.
 */
export function publicForge(forge: Forge, hosts: LinkHosts): Forge {
  return {
    ...forge,
    commit: (request, signal) => forge.commit(publicCommit(request, hosts), signal),
    openDraft: (request, signal) =>
      forge.openDraft(
        {
          ...request,
          title: publicText(request.title, hosts),
          body: publicText(request.body, hosts),
        },
        signal,
      ),
    ...publicWrites(forge, hosts),
  };
}

/**
 * Wraps the tracker of a mount that is also a forge, such as its issues, so every comment it posts drops the keys and links `publicText` drops; its other writes carry no free text.
 * @param tracker The tracker.
 * @param hosts The link hosts of its mount.
 * @returns The tracker, posting only scrubbed comments.
 */
export function publicTracker(tracker: Tracker, hosts: LinkHosts): Tracker {
  return {
    ...tracker,
    write: (write, signal) =>
      tracker.write(
        write.slot.startsWith('comment:')
          ? { ...write, desired: publicText(write.desired, hosts) }
          : write,
        signal,
      ),
  };
}
