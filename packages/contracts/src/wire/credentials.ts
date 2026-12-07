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

/** Whether a personal access token only reads, capping its owner at Viewer, or acts with every role its owner holds. */
const TokenAccess = z.enum(['read', 'write']);

/** A personal access token to make: a name to know it by, and what it may do. */
export const TokenInput = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^\P{Cc}*$/u, 'use no control characters'),
  access: TokenAccess,
});

/** One of the caller's own access tokens. */
export const TokenRef = z.strictObject({ tokenId: Identifier });

/** A personal access token as its owner sees it, never its text. */
export const AccessToken = z.strictObject({
  tokenId: Identifier,
  name: z.string().min(1).max(60),
  access: TokenAccess,
  createdAt: Instant,
  lastUsedAt: Instant.nullable(),
  revokedAt: Instant.nullable(),
});

/** The caller's own access tokens, newest first, and the address of `/mcp` when the server knows its public address. */
export const AccessTokens = z.strictObject({
  tokens: z.array(AccessToken).max(200),
  address: z.url().max(2100).nullable(),
});

/** A token just made, with its text: shown this once, since the server keeps only its hash. */
export const AccessTokenCreated = z.strictObject({
  ...AccessToken.shape,
  token: z.string().regex(/^edgar_pat_[A-Za-z0-9_-]{43}$/),
});

/** Schemes a browser runs or opens in the page; an app is never sent back to one. */
const unsafeSchemes = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'blob:',
  'file:',
  'filesystem:',
  'about:',
  'view-source:',
  'ws:',
  'wss:',
  'ftp:',
]);

/** The hosts plain http may return to: this machine only. */
const loopbackHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * Tells whether an app may be sent back to an address after sign-in: https, plain http only on loopback, or an app's own scheme as native apps use, never with a fragment.
 * @param text The address.
 * @returns True when it may.
 */
function isRedirectUri(text: string): boolean {
  if (text.includes('#') || !URL.canParse(text)) return false;
  const url = new URL(text);
  if (url.protocol === 'https:') return url.hostname !== '';
  if (url.protocol === 'http:') return loopbackHosts.has(url.hostname);
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !unsafeSchemes.has(url.protocol);
}

/** An address an MCP client is sent back to after sign-in: https, plain http only on loopback, or an app's own scheme, such as `acme-desk://`, with no fragment. */
export const RedirectUri = z
  .string()
  .max(10_000)
  .refine(isRedirectUri, 'use https, http on loopback, or an app scheme, with no fragment');

/** An MCP client's request to connect as the signed-in member, as the consent page reads it from its address: the registered app, where it returns, and its S256 PKCE challenge. */
export const ConnectionRequest = z.strictObject({
  clientId: Identifier,
  redirectUri: RedirectUri,
  responseType: z.literal('code'),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'send an S256 code challenge'),
  codeChallengeMethod: z.literal('S256'),
  state: z.string().max(2000).optional(),
});

/** What the consent page shows of a request: the app's name, where it returns you, and the address that tells the app you said no. */
export const ConnectionCheck = z.strictObject({
  clientName: z.string().min(1).max(60),
  returnsTo: z.string().min(1).max(4000),
  denied: RedirectUri,
});

/** A connection the signed-in member allows, with what its tokens may do. */
export const ConnectionInput = z.strictObject({ ...ConnectionRequest.shape, access: TokenAccess });

/** The address the app is sent back to with its one-time code. */
export const ConnectionAllowed = z.strictObject({ redirect: RedirectUri });
