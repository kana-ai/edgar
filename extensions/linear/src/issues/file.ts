import {
  err,
  ok,
  problem,
  type CardRequest,
  type FiledCard,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { recordId, type LinearTrackerContext } from './find';

const filingQuery = `query Filing($id: ID!, $team: String!) {
  viewer { id }
  teams(first: 1, filter: { key: { eq: $team } }) { nodes { id } }
  issues(first: 1, filter: { id: { eq: $id } }) { nodes { identifier url } }
}`;

const createMutation = `mutation File($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { identifier url } }
}`;

const Card = z.object({ identifier: z.string().min(1).max(40), url: z.url().max(2000) });

const Filing = z.object({
  viewer: z.object({ id: z.string().min(1).max(100) }),
  teams: z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(100) })).max(1) }),
  issues: z.object({ nodes: z.array(Card).max(1) }),
});

const Created = z.object({ issueCreate: z.object({ success: z.literal(true), issue: Card }) });

/**
 * Sends one GraphQL document about a card being filed, and parses its answer.
 * @param context The key and the fetcher.
 * @param request The document, its variables, its operation, whether it only reads, and the answer's shape.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
async function sendFiling<T>(
  context: LinearTrackerContext,
  request: {
    readonly query: string;
    readonly variables: Readonly<Record<string, unknown>>;
    readonly operation: string;
    readonly read: boolean;
    readonly schema: z.ZodType<T>;
  },
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const call = { operation: request.operation, target: undefined, read: request.read };
  const token = context.environment.LINEAR_API_KEY;
  const data = await graphql({ ...request, ...call, fetch: context.fetch, token }, signal);
  if (!data.ok) return data;
  const parsed = request.schema.safeParse(data.value);
  return parsed.success ? ok(parsed.data) : err(badAnswer(call, parsed.error.issues));
}

/**
 * Files a card in the mount's first team, assigned to the API key's own user, under a card id derived from the request key: a card already filed for the key is returned as it is, so a repeated ask files once.
 * @param context The key, the fetcher and the mount's teams.
 * @param card The key, title and text.
 * @param signal Cancels the calls.
 * @returns The card's short key and link, or the failure; a mount with no team, or a team Linear does not have, is `error_linear_team_unknown`.
 */
export async function fileCard(
  context: LinearTrackerContext,
  card: CardRequest,
  signal: AbortSignal,
): Promise<Result<FiledCard, ProviderError>> {
  const id = recordId(`card:${card.key}`);
  const team = context.options?.teams?.[0] ?? '';
  const variables = { id, team };
  const read = { query: filingQuery, variables, operation: 'issue.file', read: true };
  const found = await sendFiling(context, { ...read, schema: Filing }, signal);
  if (!found.ok) return found;
  const filed = found.value.issues.nodes[0];
  if (filed !== undefined) return ok({ key: filed.identifier, url: filed.url });
  const teamId = found.value.teams.nodes[0]?.id;
  if (teamId === undefined) {
    const missing = problem(errors, 'error_linear_team_unknown', { team: JSON.stringify(team) });
    return err(notSent(missing, { operation: 'issue.create', target: undefined, read: false }));
  }
  const input = {
    id,
    teamId,
    title: card.title,
    description: card.body,
    assigneeId: found.value.viewer.id,
  };
  const create = { query: createMutation, variables: { input }, operation: 'issue.create' };
  const created = await sendFiling(context, { ...create, read: false, schema: Created }, signal);
  if (!created.ok) return created;
  const issue = created.value.issueCreate.issue;
  return ok({ key: issue.identifier, url: issue.url });
}
