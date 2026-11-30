import type { Fetcher, Secret } from '@edgar/core';
import { z } from 'zod';

/** What the Linear feeder is built from: the mount's options, its API key and the host's fetcher. */
export interface LinearFeedContext {
  readonly options: {
    readonly teams?: readonly string[] | undefined;
    readonly label?: string | undefined;
    readonly assigned?: 'me' | undefined;
    readonly excludeAssigneeEmails?: readonly string[] | undefined;
  };
  readonly environment: { readonly LINEAR_API_KEY: Secret };
  readonly fetch: Fetcher;
}

/** The host every link the feeder hands on is rebuilt on. */
export const linearHost = 'https://linear.app';

/** Linear's state types that read as a closed card. */
export const closedTypes: ReadonlySet<string> = new Set(['completed', 'canceled', 'duplicate']);

/** The fields of an issue every read of one asks for. */
export const issueFields = `
      id
      identifier
      title
      description
      url
      updatedAt
      state { type }
      priority
      creator { id email name }
      assignee { id email }
      labels(first: 50) { nodes { name } }`;

/** A person as Linear names one: an id, an address and, when it gives one, a name. */
export const Person = z.object({
  id: z.string().min(1).max(100),
  email: z.string().max(320),
  name: z.string().max(200).optional(),
});

/** A person as Linear names one. */
export type Person = z.output<typeof Person>;

/** One issue as the feed and a card read ask for it. */
export const Issue = z.object({
  id: z.string().min(1).max(100),
  identifier: z.string().min(1).max(100).optional(),
  title: z.string().max(4096),
  description: z.string().max(1_048_576).nullable(),
  url: z.url().max(2048),
  updatedAt: z.iso.datetime(),
  state: z.object({ type: z.string().max(50) }),
  priority: z.number().optional(),
  creator: Person.nullable(),
  assignee: z.object({ id: z.string().min(1).max(100), email: z.string().max(320) }).nullable(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string().max(200) })).max(50) }),
});

/** One issue as Linear gives it. */
export type Issue = z.output<typeof Issue>;

/** The API key's own user. */
export const Viewer = z.object({
  id: z.string().min(1).max(100),
  displayName: z.string().min(1).max(200).optional(),
});

/** The API key's own user, as Linear gives it. */
export type Viewer = z.output<typeof Viewer>;
