import {
  cardIdOf,
  err,
  ok,
  problem,
  upstreamId,
  type CardPage,
  type CardQuery,
  type CardRequest,
  type FiledCard,
  type FoundCard,
  type ProviderError,
  type Result,
  type StoredCard,
  type UpstreamId,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { cardFilterOf } from './card';
import type { LinearTrackerContext } from './find';
import { closedTypes } from './shapes';

const filingQuery = `query Filing($id: ID!, $team: String!, $names: [String!]!, $assignee: String!) {
  viewer { id }
  users(first: 1, filter: { email: { eq: $assignee } }) { nodes { id } }
  teams(first: 1, filter: { key: { eq: $team } }) {
    nodes { id labels(first: 100, filter: { name: { in: $names } }) { nodes { id name } } }
  }
  issueLabels(first: 100, filter: { name: { in: $names }, team: { null: true } }) { nodes { id name } }
  issues(first: 1, filter: { id: { eq: $id } }) { nodes { identifier url } }
}`;

const labelMutation = `mutation Label($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) { success issueLabel { id } }
}`;

const createMutation = `mutation File($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { identifier url } }
}`;

const foundQuery = `query Found($filter: IssueFilter!) {
  issues(first: 1, filter: $filter) { nodes { id identifier url } }
}`;

const incidentsQuery = `query Incidents($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(first: $first, after: $after, filter: $filter) {
    nodes { id url title description }
    pageInfo { hasNextPage endCursor }
  }
}`;

const Card = z.object({ identifier: z.string().min(1).max(40), url: z.url().max(2000) });

const Found = z.object({
  issues: z.object({
    nodes: z.array(Card.extend({ id: z.string().min(1).max(100) })).max(1),
  }),
});

const Named = z.object({
  nodes: z.array(z.object({ id: z.string().max(100), name: z.string().max(200) })).max(100),
});

const Filing = z.object({
  viewer: z.object({ id: z.string().min(1).max(100) }),
  users: z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(100) })).max(1) }),
  teams: z.object({
    nodes: z.array(z.object({ id: z.string().min(1).max(100), labels: Named })).max(1),
  }),
  issueLabels: Named,
  issues: z.object({ nodes: z.array(Card).max(1) }),
});

const LabelCreated = z.object({
  issueLabelCreate: z.object({
    success: z.literal(true),
    issueLabel: z.object({ id: z.string().max(100) }),
  }),
});

const Created = z.object({ issueCreate: z.object({ success: z.literal(true), issue: Card }) });

const Incidents = z.object({
  issues: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          url: z.string().max(2000),
          title: z.string().max(1000),
          description: z.string().max(1_048_576).nullable(),
        }),
      )
      .max(50),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(500).nullable() }),
  }),
});

const storedFields = 'title description updatedAt state { type }';

const textQuery = `query CardText($id: ID!) {
  issues(first: 1, filter: { id: { eq: $id } }) { nodes { ${storedFields} } }
}`;

const retextMutation = `mutation Retext($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { ${storedFields} } }
}`;

/** A card's text, version and state as Linear stores them. */
const Stored = z.object({
  title: z.string().max(4096),
  description: z.string().max(1_048_576).nullable(),
  updatedAt: z.iso.datetime(),
  state: z.object({ type: z.string().max(50) }),
});

const StoredRead = z.object({ issues: z.object({ nodes: z.array(Stored).max(1) }) });

const Retexted = z.object({
  issueUpdate: z.object({ success: z.literal(true), issue: Stored }),
});

const teamKeysQuery = `query TeamKeys($first: Int!) {
  teams(first: $first) { nodes { key } }
}`;

/** The team keys Linear answers, each the prefix of its cards' keys. */
const TeamKeys = z.object({
  teams: z.object({ nodes: z.array(z.object({ key: z.string().min(1).max(10) })).max(250) }),
});

/** The most teams one read of key prefixes asks Linear for. */
const teamLimit = 250;

/** The most cards one page of incidents asks Linear for. */
const pageLimit = 50;

/**
 * Sends one GraphQL document about a card being filed or listed, and parses its answer.
 * @param context The key and the fetcher.
 * @param request The document, its variables, its operation, its target, whether it only reads, and the answer's shape.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
async function sendFiling<T>(
  context: LinearTrackerContext,
  request: {
    readonly query: string;
    readonly variables: Readonly<Record<string, unknown>>;
    readonly operation: string;
    readonly target?: string;
    readonly read: boolean;
    readonly schema: z.ZodType<T>;
  },
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const call = { operation: request.operation, target: request.target, read: request.read };
  const token = context.environment.LINEAR_API_KEY;
  const data = await graphql({ ...request, ...call, fetch: context.fetch, token }, signal);
  if (!data.ok) return data;
  const parsed = request.schema.safeParse(data.value);
  return parsed.success ? ok(parsed.data) : err(badAnswer(call, parsed.error.issues));
}

/**
 * Finds the id of each label a card wears, the team's own before the workspace's, creating on the team any it lacks.
 * @param context The key and the fetcher.
 * @param held The team and the labels Linear holds of those names.
 * @param names The label names.
 * @param signal Cancels the calls.
 * @returns The label ids, or the first failure.
 */
async function labelIds(
  context: LinearTrackerContext,
  held: { readonly team: string; readonly known: z.output<typeof Named>['nodes'] },
  names: readonly string[],
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  const ids: string[] = [];
  for (const name of names) {
    const known = held.known.find((label) => label.name === name);
    if (known !== undefined) {
      ids.push(known.id);
      continue;
    }
    const variables = { input: { teamId: held.team, name } };
    const create = { query: labelMutation, variables, operation: 'labels.create', target: name };
    const created = await sendFiling(
      context,
      { ...create, read: false, schema: LabelCreated },
      signal,
    );
    if (!created.ok) return created;
    ids.push(created.value.issueLabelCreate.issueLabel.id);
  }
  return ok(ids);
}

/**
 * Picks the user a card is assigned to: the person the request names by email, else the API key's own user unless the request says not to.
 * @param card The request.
 * @param found The filing read, with the user the email names and the API key's own user.
 * @returns The user id, undefined for nobody, or `error_linear_assignee_unknown` when Linear has no user of that email.
 */
function assigneeOf(
  card: CardRequest,
  found: z.output<typeof Filing>,
): Result<string | undefined, ProviderError> {
  if (card.assignee === undefined) return ok(card.assign === false ? undefined : found.viewer.id);
  const person = found.users.nodes[0];
  if (person !== undefined) return ok(person.id);
  const missing = problem(errors, 'error_linear_assignee_unknown', { assignee: card.assignee });
  return err(notSent(missing, { operation: 'issue.create', target: undefined, read: false }));
}

/**
 * Files a card in the team the request names, else the mount's first team, under a card id derived from the request key, with its labels, found on the team or the workspace or created on the team, and assigned to the person the request names by email, else to the API key's own user unless the request says not to: a card already filed for the key is returned as it is, so a repeated ask or a retried send files once.
 * @param context The key, the fetcher and the mount's teams.
 * @param card The key, title, text, labels, team and assignment.
 * @param signal Cancels the calls.
 * @returns The card's short key and link, or the failure; no team, or a team Linear does not have, is `error_linear_team_unknown`, and an assignee Linear does not have is `error_linear_assignee_unknown`.
 */
export async function fileCard(
  context: LinearTrackerContext,
  card: CardRequest,
  signal: AbortSignal,
): Promise<Result<FiledCard, ProviderError>> {
  const id = cardIdOf(card.key);
  const team = card.team ?? context.options?.teams?.[0] ?? '';
  const names = card.labels ?? [];
  const variables = { id, team, names, assignee: card.assignee ?? '' };
  const read = { query: filingQuery, variables, operation: 'issue.file', read: true };
  const found = await sendFiling(context, { ...read, schema: Filing }, signal);
  if (!found.ok) return found;
  const filed = found.value.issues.nodes[0];
  if (filed !== undefined) return ok({ key: filed.identifier, url: filed.url });
  const teamFound = found.value.teams.nodes[0];
  if (teamFound === undefined) {
    const missing = problem(errors, 'error_linear_team_unknown', { team: JSON.stringify(team) });
    return err(notSent(missing, { operation: 'issue.create', target: undefined, read: false }));
  }
  const assignee = assigneeOf(card, found.value);
  if (!assignee.ok) return assignee;
  const known = [...teamFound.labels.nodes, ...found.value.issueLabels.nodes];
  const labels = await labelIds(context, { team: teamFound.id, known }, names, signal);
  if (!labels.ok) return labels;
  const input = {
    id,
    teamId: teamFound.id,
    title: card.title,
    description: card.body,
    ...(names.length > 0 ? { labelIds: labels.value } : {}),
    ...(assignee.value === undefined ? {} : { assigneeId: assignee.value }),
  };
  const create = { query: createMutation, variables: { input }, operation: 'issue.create' };
  const created = await sendFiling(context, { ...create, read: false, schema: Created }, signal);
  if (!created.ok) return created;
  const issue = created.value.issueCreate.issue;
  return ok({ key: issue.identifier, url: issue.url });
}

/**
 * Lists one page of the cards that wear a label and are not completed or canceled, in the query's team when it names one.
 * @param context The key and the fetcher.
 * @param query The label, the team, the cursor and the page size, at most 50.
 * @param signal Cancels the call.
 * @returns The page, or the failure.
 */
export async function listIncidents(
  context: LinearTrackerContext,
  query: CardQuery,
  signal: AbortSignal,
): Promise<Result<CardPage, ProviderError>> {
  const filter = {
    labels: { name: { eq: query.label } },
    state: { type: { nin: ['completed', 'canceled'] } },
    ...(query.team === undefined ? {} : { team: { key: { eq: query.team } } }),
  };
  const first = Math.max(1, Math.min(query.limit, pageLimit));
  const variables = { filter, first, after: query.cursor };
  const list = { query: incidentsQuery, variables, operation: 'issues.incidents' };
  const page = await sendFiling(
    context,
    { ...list, target: query.label, read: true, schema: Incidents },
    signal,
  );
  if (!page.ok) return page;
  const { nodes, pageInfo } = page.value.issues;
  const cards = nodes.map((node) => ({
    id: upstreamId.parse(node.id),
    url: node.url,
    title: node.title,
    body: node.description ?? '',
  }));
  return ok({ cards, next: pageInfo.hasNextPage ? pageInfo.endCursor : null });
}

/**
 * Reads the key prefixes of the cards of the mount's whole Linear workspace: every team's key, read from Linear when asked, whatever teams the mount reads, joined with the team keys its `teams` option names; a failed read is a failure, never a shorter list, so the caller can fail closed.
 * shortcut: one page of 250 teams; read further pages if a workspace ever has more.
 * @param context The key, the fetcher and the mount's options.
 * @param signal Cancels the call.
 * @returns The prefixes, or the failure.
 */
export async function teamKeys(
  context: LinearTrackerContext,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  const read = { query: teamKeysQuery, variables: { first: teamLimit }, operation: 'teams.keys' };
  const answer = await sendFiling(context, { ...read, read: true, schema: TeamKeys }, signal);
  if (!answer.ok) return answer;
  const keys = answer.value.teams.nodes.map((node) => node.key);
  return ok([...new Set([...(context.options?.teams ?? []), ...keys])]);
}

/**
 * Finds a card by its short key, such as ENG-412, by its team's key and its number, as a person names it.
 * @param context The key and the fetcher.
 * @param key The card's short key.
 * @param signal Cancels the call.
 * @returns The card's id, key and link, undefined when Linear has no such card, or the classified failure.
 */
export async function findCard(
  context: LinearTrackerContext,
  key: string,
  signal: AbortSignal,
): Promise<Result<FoundCard | undefined, ProviderError>> {
  const filter = cardFilterOf(key);
  if (filter === undefined) return ok(undefined);
  const read = { query: foundQuery, variables: { filter }, operation: 'issues.get', target: key };
  const answer = await sendFiling(context, { ...read, read: true, schema: Found }, signal);
  if (!answer.ok) return answer;
  const found = answer.value.issues.nodes[0];
  return ok(
    found === undefined
      ? undefined
      : { id: upstreamId.parse(found.id), key: found.identifier, url: found.url },
  );
}

/**
 * Maps a card as Linear stores it to the card a retext reads and answers.
 * @param issue The card's title, description, version and state.
 * @returns The stored card.
 */
function storedOf(issue: z.output<typeof Stored>): StoredCard {
  return {
    title: issue.title,
    body: issue.description ?? '',
    version: issue.updatedAt,
    open: !closedTypes.has(issue.state.type),
  };
}

/**
 * Reads a card's title, description, version and state as Linear stores them, by its id.
 * @param context The key and the fetcher.
 * @param card The card's id.
 * @param signal Cancels the call.
 * @returns The card, undefined when Linear has no such card, or the classified failure.
 */
export async function readText(
  context: LinearTrackerContext,
  card: UpstreamId,
  signal: AbortSignal,
): Promise<Result<StoredCard | undefined, ProviderError>> {
  const read = { query: textQuery, variables: { id: card }, operation: 'issue.text', target: card };
  const answer = await sendFiling(context, { ...read, read: true, schema: StoredRead }, signal);
  if (!answer.ok) return answer;
  const found = answer.value.issues.nodes[0];
  return ok(found === undefined ? undefined : storedOf(found));
}

/**
 * Replaces a card's description, once, leaving its title and everything else alone, and answers the card as Linear stores it after the write, which Linear may have rewritten.
 * @param context The key and the fetcher.
 * @param card The card's id.
 * @param body The new description.
 * @param signal Cancels the call.
 * @returns The card as stored, or the classified failure; a card Linear does not have is `error_linear_invalid`.
 */
export async function retextCard(
  context: LinearTrackerContext,
  card: UpstreamId,
  body: string,
  signal: AbortSignal,
): Promise<Result<StoredCard, ProviderError>> {
  const variables = { id: card, input: { description: body } };
  const write = { query: retextMutation, variables, operation: 'issue.retext', target: card };
  const answer = await sendFiling(context, { ...write, read: false, schema: Retexted }, signal);
  return answer.ok ? ok(storedOf(answer.value.issueUpdate.issue)) : answer;
}
