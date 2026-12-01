import { z } from 'zod';
import { Identifier, Instant } from './fields';

const Provider = z.enum(['anthropic', 'openai']);

const Kind = z.enum(['subscription', 'api_key']);

/** A credential to store: its provider, its kind and the value read from stdin; a subscription serves every run of the workspace, its owner's first, and an API key only its owner's runs. An OpenAI subscription is the content of a Codex auth.json, which may span lines. */
export const CredentialInput = z
  .strictObject({
    provider: Provider,
    kind: Kind,
    value: z.string().min(8).max(16_384),
  })
  .refine(
    (input) =>
      (input.provider === 'openai' && input.kind === 'subscription') ||
      (input.value.length <= 4096 && /^[!-~]+$/.test(input.value)),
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

/** The caller's own credentials, for every role; nobody lists another member's. */
export const Credentials = z.strictObject({
  credentials: z.array(Credential).max(1000),
});

/** The variables the workspace's model keys are read from, as `edgard` reads them from .env. */
export const WorkspaceVariable = z.enum([
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKENS',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
]);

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
