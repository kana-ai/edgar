import {
  askedBy,
  ok,
  untrusted,
  upstreamId,
  type FeedItem,
  type Priority,
  type ProviderError,
  type Result,
  type TicketOwner,
} from '@edgar/core';
import { contextOf, contextsOf, type IssueContext } from './context';
import {
  closedTypes,
  linearHost,
  type Issue,
  type LinearFeedContext,
  type Person,
  type Viewer,
} from './shapes';
import { asksForWork } from './work';

/** Linear's priority numbers that are not normal; 3, and 0 for no priority, read as normal. */
const priorities: ReadonlyMap<number, Priority> = new Map([
  [1, 'urgent'],
  [2, 'high'],
  [4, 'low'],
]);

/**
 * Picks the newest of some dated entries.
 * @param entries The entries.
 * @returns The newest, or undefined when there are none.
 */
function newest<T extends { readonly createdAt: string }>(entries: readonly T[]): T | undefined {
  return entries.reduce<T | undefined>(
    (found, entry) => (found === undefined || entry.createdAt > found.createdAt ? entry : found),
    undefined,
  );
}

/**
 * Picks the oldest of some dated entries.
 * @param entries The entries.
 * @returns The oldest, or undefined when there are none.
 */
function oldest<T extends { readonly createdAt: string }>(entries: readonly T[]): T | undefined {
  return entries.reduce<T | undefined>(
    (found, entry) => (found === undefined || entry.createdAt < found.createdAt ? entry : found),
    undefined,
  );
}

/**
 * Says when someone other than the API key's user, a person or another account, last handed an issue to that user; a hand-over that user made itself, such as a run taking its card back, and an assignment nobody made never count.
 * shortcut: reads the newest 50 history entries the context holds, page further back when a card's hand-over is older.
 * @param read The issue's context, if it was read.
 * @param viewer The API key's user.
 * @returns The item's handedAt, or nothing.
 */
function handedAt(read: IssueContext | undefined, viewer: Viewer): Pick<FeedItem, 'handedAt'> {
  const handovers = (read?.history.nodes ?? []).filter(
    (entry) =>
      entry.toAssignee?.id === viewer.id && entry.actor !== null && entry.actor.id !== viewer.id,
  );
  const handover = newest(handovers);
  return handover === undefined ? {} : { handedAt: handover.createdAt };
}

/**
 * Names who handed an issue to the API key's user: when a person last assigned it, the first person who ever did, so handing a card back to restart it keeps who asked; when that user took it itself on a mention, the author of the newest comment that asked it for work.
 * shortcut: reads the newest 50 history entries and the 50 comments the context holds, page further back when a card's hand-over is older.
 * @param read The issue's context.
 * @param viewer The API key's user.
 * @returns The person, or undefined when nobody handed it over.
 */
function handedBy(read: IssueContext, viewer: Viewer): Person | undefined {
  const handovers = read.history.nodes.filter((entry) => entry.toAssignee?.id === viewer.id);
  const handover = newest(handovers);
  if (handover === undefined) return undefined;
  if (handover.actor !== null && handover.actor.id !== viewer.id) {
    const people = handovers.filter(
      (entry) => entry.actor !== null && entry.actor.id !== viewer.id,
    );
    return oldest(people)?.actor ?? handover.actor;
  }
  const asks = read.comments.nodes.filter(
    (comment) =>
      comment.user !== null && comment.user.id !== viewer.id && asksForWork(comment.body, viewer),
  );
  return newest(asks)?.user ?? undefined;
}

/**
 * Names whose request an issue is: whoever handed it to the API key's user, else its creator; on an issue that user created, whoever asked in chat, from the line Edgar ended it with; nobody otherwise. A person is named by name, or by address when Linear gives none.
 * @param issue The issue.
 * @param viewer The API key's user.
 * @param read The issue's context, if it was read.
 * @returns The item's requestedBy, or nothing.
 */
function requested(
  issue: Issue,
  viewer: Viewer,
  read: IssueContext | undefined,
): Pick<FeedItem, 'requestedBy'> {
  const creator = issue.creator?.id === viewer.id ? undefined : (issue.creator ?? undefined);
  const person = (read === undefined ? undefined : handedBy(read, viewer)) ?? creator;
  if (person !== undefined) {
    const name = person.name?.trim() ?? '';
    return { requestedBy: { name: name === '' ? person.email : name, email: person.email } };
  }
  const asker = issue.creator === null ? undefined : askedBy(issue.description ?? '');
  return asker === undefined ? {} : { requestedBy: { name: asker, email: asker } };
}

/**
 * Names the person an issue belongs to: its assignee, else its creator, each by name or by address when Linear gives none; the API key's own user is never named, so a card assigned to Edgar names its creator, and a card Edgar filed and holds names nobody.
 * @param issue The issue.
 * @param viewer The API key's user.
 * @returns The item's owner, or nothing.
 */
function ownedBy(issue: Issue, viewer: Viewer): { readonly owner?: TicketOwner } {
  const assignee = issue.assignee?.id === viewer.id ? null : issue.assignee;
  const creator = issue.creator?.id === viewer.id ? null : issue.creator;
  if (assignee !== null) return { owner: named(assignee, 'assignee') };
  return creator === null ? {} : { owner: named(creator, 'creator') };
}

/**
 * Names a person as a card's owner: by name, or by address when Linear gives none.
 * @param person The person.
 * @param role Whether they are the card's assignee or its creator.
 * @returns The owner.
 */
function named(person: Person, role: TicketOwner['role']): TicketOwner {
  const name = person.name?.trim() ?? '';
  return { name: name === '' ? person.email : name, role };
}

/**
 * Maps one Linear issue to a feed item, with its text untrusted, its short key such as ENG-412, its priority when it is not normal, and its link rebuilt on linear.app, flagged when it is assigned to the API key's own user, and naming the email of anyone else it is assigned to.
 * @param issue The issue.
 * @param viewer The id of the API key's user.
 * @returns The feed item.
 */
function toItem(issue: Issue, viewer: string): FeedItem {
  const priority = priorities.get(issue.priority ?? 0);
  return {
    ...(issue.assignee?.id === viewer ? { assignedToEdgar: true } : {}),
    ...(issue.assignee === null || issue.assignee.id === viewer
      ? {}
      : { assigneeEmail: issue.assignee.email }),
    upstreamId: upstreamId.parse(issue.id),
    ...(issue.identifier === undefined ? {} : { key: issue.identifier }),
    version: issue.updatedAt,
    author: { id: issue.creator?.id ?? 'unknown', email: issue.creator?.email },
    title: untrusted(issue.title),
    body: untrusted(issue.description ?? ''),
    labels: issue.labels.nodes.map((label) => label.name),
    url: new URL(new URL(issue.url).pathname, linearHost).href,
    state: closedTypes.has(issue.state.type) ? 'closed' : 'open',
    ...(priority === undefined ? {} : { priority }),
  };
}

/**
 * Maps a page's kept issues to feed items, each open one with its context.
 * @param context The key and the fetcher.
 * @param issues The kept issues.
 * @param viewer The API key's user.
 * @param signal Cancels the context calls.
 * @returns The feed items, or the classified failure of a context call.
 */
export async function itemsOf(
  context: LinearFeedContext,
  issues: readonly Issue[],
  viewer: Viewer,
  signal: AbortSignal,
): Promise<Result<readonly FeedItem[], ProviderError>> {
  const contexts = await contextsOf(context, issues, signal);
  if (!contexts.ok) return contexts;
  return ok(
    issues.map((issue) => {
      const read = contexts.value.get(issue.id);
      return {
        ...toItem(issue, viewer.id),
        ...requested(issue, viewer, read),
        ...handedAt(read, viewer),
        ...ownedBy(issue, viewer),
        ...contextOf(issue, read),
      };
    }),
  );
}
