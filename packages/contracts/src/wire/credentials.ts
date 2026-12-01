import { z } from 'zod';
import { Identifier, Instant } from './fields';

const Provider = z.enum(['anthropic', 'openai']);

const Kind = z.enum(['subscription', 'api_key']);

/** A credential to store: its provider, its kind and the value read from stdin; it pays only for its owner's runs. An OpenAI subscription is the content of a Codex auth.json, which may span lines. */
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
