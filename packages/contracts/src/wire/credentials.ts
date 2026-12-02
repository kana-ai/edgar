import { z } from 'zod';
import { Identifier, Instant } from './fields';

/** The id of a model provider a mounted runtime uses, such as `anthropic`; the server refuses one no mounted runtime uses. */
const Provider = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, 'use a provider id');

const Kind = z.enum(['subscription', 'api_key']);

/** A credential to store: its provider, its kind and the value read from stdin; a subscription serves every run of the workspace, its owner's first, and an API key only its owner's runs. An API key is one value; a subscription is a token, or the whole login file of a provider that keeps its subscriptions as logins, which may span lines, and the server checks which. */
export const CredentialInput = z
  .strictObject({
    provider: Provider,
    kind: Kind,
    value: z.string().min(8).max(16_384),
  })
  .refine(
    (input) =>
      input.kind === 'subscription' || (input.value.length <= 4096 && /^[!-~]+$/.test(input.value)),
    { path: ['value'], message: 'send the value alone, with no spaces or line breaks' },
  );

/** One of the caller's own credentials. */
export const CredentialRef = z.strictObject({ credentialId: Identifier });

/** A stored credential, never its value: an API key shows only its last four characters as its hint, and a subscription none. */
export const Credential = z.strictObject({
  credentialId: Identifier,
  owner: z.email().max(320),
  provider: Provider,
  kind: Kind,
  hint: z.string().min(1).max(4).nullable(),
  state: z.enum(['active', 'limited', 'broken', 'retired']),
  limitedUntil: Instant.nullable(),
  lastCheckedAt: Instant.nullable(),
  createdAt: Instant,
});

/** A model provider a mounted runtime uses, as Settings offers it: its id, its name, what its API key and subscription are called, and whether a subscription is one token or a login file, which only the command line takes. */
export const CredentialProvider = z.strictObject({
  id: Provider,
  name: z.string().min(1).max(64),
  labels: z.strictObject({
    api_key: z.string().min(1).max(64),
    subscription: z.string().min(1).max(64),
  }),
  subscription: z.enum(['token', 'login']),
});

/** The caller's own credentials, for every role; nobody lists another member's. With them, the model providers a credential may name. */
export const Credentials = z.strictObject({
  credentials: z.array(Credential).max(1000),
  providers: z.array(CredentialProvider).max(32),
});

/** The name of a variable a workspace model key is read from, as the mounted model providers name them and `edgard` reads them from .env. */
export const WorkspaceVariable = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'use the name of an environment variable');

/** One of the workspace's model keys, named by the variable it is read from. */
export const WorkspaceKeyRef = z.strictObject({ keyId: WorkspaceVariable });

/** A workspace model key: whether .env sets it and what its last test found, never its value or any part of it. */
export const WorkspaceKey = z.strictObject({
  variable: WorkspaceVariable,
  label: z.string().min(1).max(64),
  provider: Provider,
  kind: Kind,
  set: z.boolean(),
  check: z
    .strictObject({
      state: z.enum(['active', 'limited', 'broken']),
      limitedUntil: Instant.nullable(),
      checkedAt: Instant,
    })
    .nullable(),
});

/** Every workspace model key, set or not. */
export const WorkspaceKeys = z.strictObject({ keys: z.array(WorkspaceKey).max(16) });
