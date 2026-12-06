import { cardContext, ok, type FeedItem, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import type { Call } from '../client/mapping';
import { closedTypes, linearHost, Person, type Issue, type LinearFeedContext } from './shapes';

const contextQuery = `query Context($ids: [ID!]!, $first: Int!) {
  issues(filter: { id: { in: $ids } }, first: $first) {
    nodes {
      id
      comments(first: 50) { nodes { body createdAt user { id email name } } }
      history(first: 50) { nodes { createdAt actor { id email name } toAssignee { id } } }
      attachments(first: 10) { nodes { url } }
      relations(first: 10) { nodes { relatedIssue { url } } }
      inverseRelations(first: 10) { nodes { issue { url } } }
    }
  }
}`;

/** The issues whose context one call reads, so one card with long comments cannot push the answer past its size cap for the rest. */
const contextChunk = 10;

const Linked = z.object({ url: z.url().max(2048) });

const Attachment = z.object({ url: z.string().max(8192) });

const ContextAnswer = z.object({
  issues: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          comments: z.object({
            nodes: z
              .array(
                z.object({
                  body: z.string().max(1_048_576),
                  createdAt: z.iso.datetime(),
                  user: Person.nullable(),
                }),
              )
              .max(50),
          }),
          history: z.object({
            nodes: z
              .array(
                z.object({
                  createdAt: z.iso.datetime(),
                  actor: Person.nullable(),
                  toAssignee: z.object({ id: z.string().min(1).max(100) }).nullable(),
                }),
              )
              .max(50),
          }),
          attachments: z.object({ nodes: z.array(Attachment).max(10) }),
          relations: z.object({ nodes: z.array(z.object({ relatedIssue: Linked })).max(10) }),
          inverseRelations: z.object({ nodes: z.array(z.object({ issue: Linked })).max(10) }),
        }),
      )
      .max(contextChunk),
  }),
});

/** The comments, history, attachments and linked issues read for one issue. */
export type IssueContext = z.output<typeof ContextAnswer>['issues']['nodes'][number];

const contextCall: Call = { operation: 'issues.context', target: undefined, read: true };

/**
 * Rebuilds a Linear link on linear.app, as every link the feeder hands on is.
 * @param url The link Linear gave.
 * @returns The link on linear.app.
 */
function onLinear(url: string): string {
  return new URL(new URL(url).pathname, linearHost).href;
}

/**
 * Reads the comments, attachments and linked issues of the open issues of a page, ten issues a call. An answer too big or malformed to read leaves those issues without context rather than stopping the feed; any other failure fails the page.
 * @param context The key and the fetcher.
 * @param issues The page's issues.
 * @param signal Cancels the calls.
 * @returns Each read issue's context by id, or the classified failure.
 */
export async function contextsOf(
  context: LinearFeedContext,
  issues: readonly Issue[],
  signal: AbortSignal,
): Promise<Result<ReadonlyMap<string, IssueContext>, ProviderError>> {
  const open = issues
    .filter((issue) => !closedTypes.has(issue.state.type))
    .map((issue) => issue.id);
  const found = new Map<string, IssueContext>();
  for (let start = 0; start < open.length; start += contextChunk) {
    const ids = open.slice(start, start + contextChunk);
    const data = await graphql(
      {
        ...contextCall,
        fetch: context.fetch,
        token: context.environment.LINEAR_API_KEY,
        query: contextQuery,
        variables: { ids, first: ids.length },
      },
      signal,
    );
    if (!data.ok && data.error.code !== 'error_linear_bad_answer') return data;
    const parsed = ContextAnswer.safeParse(data.ok ? data.value : undefined);
    for (const node of parsed.success ? parsed.data.issues.nodes : []) found.set(node.id, node);
  }
  return ok(found);
}

/**
 * Turns an issue's read context into its feed item's comments and links: the newest comments, its attachments' links as they are, and its linked issues' links on linear.app.
 * @param issue The issue.
 * @param read The issue's context, if it was read.
 * @returns The feed item's comments and links.
 */
export function contextOf(
  issue: Issue,
  read: IssueContext | undefined,
): Pick<FeedItem, 'comments' | 'links'> {
  if (read === undefined) return {};
  const links = [
    ...read.attachments.nodes.map((attachment) => attachment.url),
    ...read.relations.nodes.map((relation) => onLinear(relation.relatedIssue.url)),
    ...read.inverseRelations.nodes.map((relation) => onLinear(relation.issue.url)),
  ];
  const comments = read.comments.nodes.map((comment) => comment.body);
  return cardContext(issue.description ?? '', comments, links);
}
