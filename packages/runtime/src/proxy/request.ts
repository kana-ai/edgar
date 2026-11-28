import { err, fromThrowing, ok, type Result } from '@edgar/core';
import { z } from 'zod';

/** A prompt-cache marker, which shapes caching only. */
const cacheControl = z.unknown().optional();

/** Inline base64 bytes; a URL or file source would have the provider fetch it, so neither is accepted anywhere. */
const base64Source = z.strictObject({
  type: z.literal('base64'),
  media_type: z.string(),
  data: z.string(),
});

/** An Anthropic text block; it carries no reference the provider could follow. */
const textBlock = z.looseObject({ type: z.literal('text'), text: z.string() });

/** An Anthropic image, inline only. */
const imageBlock = z.strictObject({
  type: z.literal('image'),
  source: base64Source,
  cache_control: cacheControl,
});

/** An Anthropic document, inline bytes or plain text only, as Claude Code sends a PDF it read. */
const documentBlock = z.strictObject({
  type: z.literal('document'),
  source: z.discriminatedUnion('type', [
    base64Source,
    z.strictObject({ type: z.literal('text'), media_type: z.string(), data: z.string() }),
  ]),
  title: z.string().optional(),
  context: z.string().optional(),
  citations: z.unknown().optional(),
  cache_control: cacheControl,
});

/** A pointer to a client tool declared in the same request, as Claude Code's tool search returns. */
const toolReference = z.strictObject({
  type: z.literal('tool_reference'),
  tool_name: z.string(),
  cache_control: cacheControl,
});

/** The blocks a conversation may hold: no server tool call or result, no MCP or container block. */
const anthropicBlock = z.discriminatedUnion('type', [
  textBlock,
  imageBlock,
  documentBlock,
  z.looseObject({ type: z.literal('tool_use'), id: z.string(), name: z.string() }),
  z.strictObject({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    content: z
      .union([
        z.string(),
        z.array(
          z.discriminatedUnion('type', [textBlock, imageBlock, documentBlock, toolReference]),
        ),
      ])
      .optional(),
    is_error: z.boolean().optional(),
    cache_control: cacheControl,
  }),
  z.looseObject({ type: z.literal('thinking') }),
  z.looseObject({ type: z.literal('redacted_thinking') }),
]);

/** A client-defined tool the caller runs itself; any server tool type is refused. */
const anthropicTool = z.strictObject({
  type: z.literal('custom').optional(),
  name: z.string(),
  description: z.string().optional(),
  input_schema: z.unknown(),
  cache_control: cacheControl,
  defer_loading: z.boolean().optional(),
  strict: z.boolean().optional(),
  eager_input_streaming: z.boolean().optional(),
});

/** A plain Messages call or token count, as Claude Code and the Agent SDK send it, including the system messages Claude Code 2.1.332 puts between turns; mcp_servers, container and every other top-level field are refused, and each message's role and content blocks are checked while its other keys, such as the output_config newer Claude Code versions add, pass through. */
export const messagesBody = z.strictObject({
  model: z.string(),
  messages: z
    .array(
      z.looseObject({
        role: z.enum(['user', 'assistant', 'system']),
        content: z.union([z.string(), z.array(anthropicBlock)]),
      }),
    )
    .optional(),
  system: z.union([z.string(), z.array(textBlock)]).optional(),
  tools: z.array(anthropicTool).optional(),
  tool_choice: z.unknown().optional(),
  metadata: z.unknown().optional(),
  max_tokens: z.number().optional(),
  thinking: z.unknown().optional(),
  context_management: z.unknown().optional(),
  output_config: z.unknown().optional(),
  stream: z.boolean().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  top_k: z.number().optional(),
  stop_sequences: z.array(z.string()).optional(),
});

/** Inline content of an OpenAI message or tool output: text and data-URL images only, never a file or a web URL. */
const openaiPart = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('input_text'), text: z.string() }),
  z.looseObject({ type: z.literal('output_text'), text: z.string() }),
  z.looseObject({ type: z.literal('refusal') }),
  z.strictObject({
    type: z.literal('input_image'),
    image_url: z.string().startsWith('data:'),
    detail: z.string().optional(),
  }),
]);

/** Text, or inline parts. */
const openaiContent = z.union([z.string(), z.array(openaiPart)]);

/** A tool Codex runs itself: functions, freeform tools and the client-side tool search; hosted tools are refused. */
const openaiTool = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('function'),
    name: z.string(),
    description: z.string().optional(),
    parameters: z.unknown(),
    strict: z.boolean().optional(),
    defer_loading: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('custom'),
    name: z.string(),
    description: z.string().optional(),
    format: z.unknown(),
    defer_loading: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('tool_search'),
    execution: z.literal('client'),
    description: z.string().optional(),
    parameters: z.unknown(),
  }),
]);

/** A named group of client tools, as Codex 0.172 sends them; it holds only the tools above, so a hosted tool cannot hide inside one. */
const openaiNamespace = z.strictObject({
  type: z.literal('namespace'),
  name: z.string(),
  description: z.string().optional(),
  tools: z.array(openaiTool),
});

/** The conversation items Codex sends; a tool search output and an additional tools item may only load client tools. */
const openaiItem = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('message'), role: z.string(), content: openaiContent }),
  z.looseObject({ type: z.literal('reasoning') }),
  z.looseObject({ type: z.literal('function_call'), call_id: z.string() }),
  z.looseObject({
    type: z.literal('function_call_output'),
    call_id: z.string(),
    output: openaiContent,
  }),
  z.looseObject({ type: z.literal('custom_tool_call'), call_id: z.string() }),
  z.looseObject({
    type: z.literal('custom_tool_call_output'),
    call_id: z.string(),
    output: openaiContent,
  }),
  z.looseObject({ type: z.literal('tool_search_call') }),
  z.looseObject({ type: z.literal('tool_search_output'), tools: z.array(openaiTool).optional() }),
  z.strictObject({
    type: z.literal('additional_tools'),
    id: z.string(),
    role: z.string(),
    tools: z.array(z.union([openaiTool, openaiNamespace])),
  }),
]);

/** A plain Responses call, as Codex sends it; previous responses, stored prompts, conversations and every other field are refused. */
export const responsesBody = z.strictObject({
  model: z.string(),
  stream: z.boolean().optional(),
  input: z.union([z.string(), z.array(openaiItem)]).optional(),
  instructions: z.string().optional(),
  tools: z.array(openaiTool).optional(),
  tool_choice: z.unknown().optional(),
  parallel_tool_calls: z.boolean().optional(),
  reasoning: z.unknown().optional(),
  store: z.boolean().optional(),
  include: z.array(z.string()).optional(),
  prompt_cache_key: z.string().optional(),
  text: z.unknown().optional(),
  client_metadata: z.unknown().optional(),
  max_output_tokens: z.number().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
});

/** The schema one allowed call's body must match. */
export type BodySchema = z.ZodType<{ readonly model: string }>;

/** A body that matched its call's schema: the model it names and the text to forward. */
export interface CheckedBody {
  readonly model: string;
  readonly body: string;
}

/**
 * Parses a request body and matches it against its call's schema; the forwarded text is serialized again from the parsed value, so a duplicate key cannot read one way here and another way upstream.
 * @param schema The call's schema.
 * @param text The body the client sent.
 * @returns The model and the text to forward, or why the body is refused.
 */
export function checkBody(schema: BodySchema, text: string): Result<CheckedBody, string> {
  const parsed = fromThrowing(
    (): unknown => JSON.parse(text),
    () => 'the body is not JSON',
  );
  if (!parsed.ok) return parsed;
  const checked = schema.safeParse(parsed.value);
  if (checked.success) return ok({ model: checked.data.model, body: JSON.stringify(parsed.value) });
  const issue = checked.error.issues[0];
  const at = issue === undefined ? '' : issue.path.map(String).join('.');
  return err(`${at === '' ? 'the body' : at}: ${issue?.message ?? 'not allowed'}`);
}

/** The system line the Messages API asks of a request on a Claude subscription token, as Claude Code sends it. */
export const subscriptionSystem = "You are Claude Code, Anthropic's official CLI for Claude.";

/** The start that the identity lines of Claude Code and of the Agent SDK share. */
const claudeCodeIdentity = "You are Claude Code, Anthropic's official CLI for Claude";

/** The system field of a Messages body; every other field passes through as sent. */
const systemField = z.looseObject({ system: z.union([z.string(), z.array(textBlock)]).optional() });

/**
 * Makes a checked Messages body one a Claude subscription token may send: the Claude Code system line goes first, unless a system block already starts with Claude Code's identity, as the blocks of Claude Code and the Agent SDK do.
 * @param body A body that passed `checkBody`.
 * @returns The body to send on a subscription token.
 */
export function subscriptionBody(body: string): string {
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

/** The Anthropic beta flags plain calls need; any other flag, such as mcp-client, web-fetch, code-execution, files-api, advisor-tool or context-1m, is stripped. */
const anthropicBetas: ReadonlySet<string> = new Set([
  'claude-code-20250219',
  'interleaved-thinking-2025-05-14',
  'context-management-2025-06-27',
  'thinking-token-count-2026-05-13',
  'advanced-tool-use-2025-11-20',
  'effort-2025-11-24',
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
export function allowedBetas(header: string | null): string | undefined {
  const kept = (header ?? '')
    .split(',')
    .map((flag) => flag.trim())
    .filter((flag) => anthropicBetas.has(flag));
  return kept.length === 0 ? undefined : kept.join(',');
}
