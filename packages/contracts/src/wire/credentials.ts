import { z } from 'zod';
import { Identifier, Instant } from './fields';

const Provider = z.enum(['anthropic', 'openai']);

const Kind = z.enum(['subscription', 'api_key']);

/** A credential to store: its provider, its kind, the value read from stdin, and whether its owner lends it to teammates' runs (a subscription only when edgar.toml allows it); an OpenAI subscription is the content of a Codex auth.json, which may span lines. */
export const CredentialInput = z
  .strictObject({
    provider: Provider,
    kind: Kind,
    value: z.string().min(8).max(16_384),
    lent: z.boolean().default(false),
  })
  .refine(
    (input) =>
      (input.provider === 'openai' && input.kind === 'subscription') ||
      (input.value.length <= 4096 && /^[!-~]+$/.test(input.value)),
    { path: ['value'], message: 'send the value alone, with no spaces or line breaks' },
  );

/** One of the caller's own credentials. */
export const CredentialRef = z.strictObject({ credentialId: Identifier });

/** A stored credential, never its value. */
export const Credential = z.strictObject({
  credentialId: Identifier,
  owner: z.email().max(320),
  provider: Provider,
  kind: Kind,
  lent: z.boolean(),
  state: z.enum(['active', 'limited', 'broken', 'retired']),
  limitedUntil: Instant.nullable(),
  lastCheckedAt: Instant.nullable(),
  createdAt: Instant,
});

/** The caller's own credentials (every member's only on the host's local socket), and whether edgar.toml lets members lend subscriptions. */
export const Credentials = z.strictObject({
  credentials: z.array(Credential).max(1000),
  lendSubscriptions: z.boolean(),
});
