import { err, ok, type FeedItem, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, type Call } from '../client/mapping';
import { itemsOf } from './items';
import { issueFields, Issue, Viewer, type LinearFeedContext } from './shapes';

const cardQuery = `query Card($filter: IssueFilter!) {
  viewer { id displayName }
  issues(filter: $filter, first: 1) {
    nodes {${issueFields}
    }
  }
}`;

const CardAnswer = z.object({
  viewer: Viewer,
  issues: z.object({ nodes: z.array(Issue).max(1) }),
});

const cardCall: Call = { operation: 'issues.get', target: undefined, read: true };

const issueLink = /^https:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z0-9]{1,50}-[0-9]{1,9})(?:[/?#]|$)/;
const issueKey = /^([A-Za-z0-9]{1,50})-([0-9]{1,9})$/;
const issueUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Builds the issue filter of a card as a person names it: its link on linear.app, its short key such as ENG-412, or its id.
 * @param reference The card's link, key or id.
 * @returns The filter, or undefined when the reference names no Linear issue.
 */
export function cardFilterOf(reference: string): Record<string, unknown> | undefined {
  const trimmed = reference.trim();
  const key = issueLink.exec(trimmed)?.[1] ?? trimmed;
  const parts = issueKey.exec(key);
  if (parts !== null)
    return {
      team: { key: { eq: (parts[1] ?? '').toUpperCase() } },
      number: { eq: Number(parts[2]) },
    };
  return issueUuid.test(trimmed) ? { id: { eq: trimmed.toLowerCase() } } : undefined;
}

/**
 * Reads one issue as the feed reads it, with its context, by its link, short key or id, whatever the mount's team, label or assignee filters say.
 * @param context The key and the fetcher.
 * @param reference The card's link, key or id.
 * @param signal Cancels the calls.
 * @returns The feed item, undefined when Linear has no such issue, or the classified failure.
 */
export async function readCard(
  context: LinearFeedContext,
  reference: string,
  signal: AbortSignal,
): Promise<Result<FeedItem | undefined, ProviderError>> {
  const filter = cardFilterOf(reference);
  if (filter === undefined) return ok(undefined);
  const data = await graphql(
    {
      ...cardCall,
      fetch: context.fetch,
      token: context.environment.LINEAR_API_KEY,
      query: cardQuery,
      variables: { filter },
    },
    signal,
  );
  if (!data.ok) return data;
  const answer = CardAnswer.safeParse(data.value);
  if (!answer.success) return err(badAnswer(cardCall, answer.error.issues));
  const items = await itemsOf(context, answer.data.issues.nodes, answer.data.viewer, signal);
  return items.ok ? ok(items.value[0]) : items;
}
