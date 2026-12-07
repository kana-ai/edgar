import {
  err,
  ok,
  upstreamId,
  type Assignee,
  type Fetcher,
  type ProviderError,
  type Result,
  type Secret,
  type UpstreamId,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, type Call } from '../client/mapping';

const assigneesQuery = `query Assignees($ids: [ID!]!, $first: Int!) {
  viewer { id }
  issues(filter: { id: { in: $ids } }, first: $first) {
    nodes { id assignee { id email name } }
  }
}`;

/** The cards whose assignee one call reads. */
const assigneesChunk = 50;

/** A card's assignee as Linear reads it. */
export const Person = z.object({
  id: z.string().min(1).max(100),
  email: z.string().max(320),
  name: z.string().max(200).optional(),
});

const AssigneesAnswer = z.object({
  viewer: z.object({ id: z.string().min(1).max(100) }),
  issues: z.object({
    nodes: z
      .array(z.object({ id: z.string().min(1).max(100), assignee: Person.nullable() }))
      .max(assigneesChunk),
  }),
});

const call: Call = { operation: 'issues.assignees', target: undefined, read: true };

/**
 * Tells who a card's assignee is: the API key's own user, a person, named by name or by address when Linear gives none, or nobody.
 * @param person The card's assignee, or null.
 * @param viewer The id of the API key's user.
 * @returns The assignee.
 */
export function assigneeOf(person: z.output<typeof Person> | null, viewer: string): Assignee {
  if (person === null) return { kind: 'nobody' };
  if (person.id === viewer) return { kind: 'edgar' };
  const name = person.name?.trim() ?? '';
  return {
    kind: 'person',
    person: { name: name === '' ? person.email : name, email: person.email },
  };
}

/**
 * Reads who each card is assigned to now, fifty cards a call; a card Linear does not find is left out.
 * @param context The API key and the host's fetcher.
 * @param ids The cards' upstream ids.
 * @param signal Cancels the calls.
 * @returns Each found card's assignee by id, or the classified failure.
 */
export async function assigneesOf(
  context: { readonly environment: { readonly LINEAR_API_KEY: Secret }; readonly fetch: Fetcher },
  ids: readonly UpstreamId[],
  signal: AbortSignal,
): Promise<Result<ReadonlyMap<UpstreamId, Assignee>, ProviderError>> {
  const found = new Map<UpstreamId, Assignee>();
  for (let start = 0; start < ids.length; start += assigneesChunk) {
    const chunk = ids.slice(start, start + assigneesChunk);
    const data = await graphql(
      {
        ...call,
        fetch: context.fetch,
        token: context.environment.LINEAR_API_KEY,
        query: assigneesQuery,
        variables: { ids: chunk, first: chunk.length },
      },
      signal,
    );
    if (!data.ok) return data;
    const answer = AssigneesAnswer.safeParse(data.value);
    if (!answer.success) return err(badAnswer(call, answer.error.issues));
    const viewer = answer.data.viewer.id;
    for (const node of answer.data.issues.nodes)
      found.set(upstreamId.parse(node.id), assigneeOf(node.assignee, viewer));
  }
  return ok(found);
}
