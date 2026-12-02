import { fromThrowing, ok, type Problem, type Result } from '@edgar/core';
import type { Outgoing, ProviderCredential, ProviderRequest } from '@edgar/runtime';
import { z } from 'zod';
import { textBlock } from './body';

/** Anthropic's API host. */
export const host = 'api.anthropic.com';

/** The beta flag every request on a Claude subscription token carries. */
const subscriptionBeta = 'oauth-2025-04-20';

/** The system line the Messages API asks of a request on a Claude subscription token, as Claude Code sends it. */
const subscriptionSystem = "You are Claude Code, Anthropic's official CLI for Claude.";

/** The start that the identity lines of Claude Code and of the Agent SDK share. */
const claudeCodeIdentity = "You are Claude Code, Anthropic's official CLI for Claude";

/** The system field of a Messages body; every other field passes through as sent. */
const systemField = z.looseObject({ system: z.union([z.string(), z.array(textBlock)]).optional() });

/**
 * Makes a checked Messages body one a Claude subscription token may send: the Claude Code system line goes first, unless a system block already starts with Claude Code's identity, as the blocks of Claude Code and the Agent SDK do.
 * @param body A body that passed `checkBody`.
 * @returns The body to send on a subscription token.
 */
function subscriptionBody(body: string): string {
  const parsed = fromThrowing(
    (): unknown => JSON.parse(body),
    () => body,
  );
  const read = parsed.ok ? systemField.safeParse(parsed.value) : undefined;
  if (read === undefined || !read.success) return body;
  const { system } = read.data;
  const blocks: readonly { readonly type: string; readonly text: string }[] =
    typeof system === 'string' ? [{ type: 'text', text: system }] : (system ?? []);
  if (blocks.some((block) => block.text.startsWith(claudeCodeIdentity))) return body;
  return JSON.stringify({
    ...read.data,
    system: [{ type: 'text', text: subscriptionSystem }, ...blocks],
  });
}

/** The Anthropic beta flags plain calls need, `per-turn-control-2026-07-01` being the one Claude Code sends when a message carries its own effort; any other flag, such as mcp-client, web-fetch, code-execution, files-api, advisor-tool or context-1m, is stripped. */
const anthropicBetas: ReadonlySet<string> = new Set([
  'claude-code-20250219',
  'interleaved-thinking-2025-05-14',
  'context-management-2025-06-27',
  'thinking-token-count-2026-05-13',
  'advanced-tool-use-2025-11-20',
  'effort-2025-11-24',
  'per-turn-control-2026-07-01',
  'thinking-display-updates-2026-08-18',
  'prompt-caching-2024-07-31',
  'token-efficient-tools-2025-02-19',
  'fine-grained-tool-streaming-2025-05-14',
]);

/**
 * Keeps the allowed flags of an anthropic-beta header.
 * @param header The header the client sent, if any.
 * @returns The allowed flags joined, or undefined when none is left.
 */
function allowedBetas(header: string | null): string | undefined {
  const kept = (header ?? '')
    .split(',')
    .map((flag) => flag.trim())
    .filter((flag) => anthropicBetas.has(flag));
  return kept.length === 0 ? undefined : kept.join(',');
}

/**
 * Reads the auth headers of a credential: an API key in x-api-key with the given beta flags, a subscription token as a bearer with its beta flag added to them.
 * @param credential The credential.
 * @param betas The beta flags the request may carry, if any.
 * @returns The headers.
 */
function signed(credential: ProviderCredential, betas: string | undefined): Record<string, string> {
  if (credential.kind === 'api_key')
    return {
      'x-api-key': credential.value,
      ...(betas === undefined ? {} : { 'anthropic-beta': betas }),
    };
  return {
    authorization: `Bearer ${credential.value}`,
    'anthropic-beta': betas === undefined ? subscriptionBeta : `${betas},${subscriptionBeta}`,
  };
}

/**
 * Signs an admitted Messages call: the client's API version and allowed beta flags pass, the credential signs it, and a subscription token's body gets the Claude Code system line.
 * @param request The admitted request.
 * @param credential The credential to sign with.
 * @returns What to send to Anthropic.
 */
export function outgoing(request: ProviderRequest, credential: ProviderCredential): Outgoing {
  const version = request.headers.get('anthropic-version');
  return {
    url: `https://${host}${request.call}${request.search}`,
    headers: {
      ...(version === null ? {} : { 'anthropic-version': version }),
      ...signed(credential, allowedBetas(request.headers.get('anthropic-beta'))),
    },
    body: credential.kind === 'subscription' ? subscriptionBody(request.body) : request.body,
  };
}

/**
 * Builds the smallest Messages call that proves a credential works: one output token from the smallest model.
 * @param credential The credential.
 * @returns The call.
 */
export function probe(credential: ProviderCredential): Result<Outgoing, Problem> {
  const body = {
    model: 'claude-haiku-4-5',
    max_tokens: 1,
    messages: [{ role: 'user', content: 'Say ok.' }],
    ...(credential.kind === 'subscription' ? { system: subscriptionSystem } : {}),
  };
  return ok({
    url: `https://${host}/v1/messages`,
    headers: { 'anthropic-version': '2023-06-01', ...signed(credential, undefined) },
    body: JSON.stringify(body),
  });
}
