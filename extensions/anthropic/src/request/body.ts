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
export const textBlock = z.looseObject({ type: z.literal('text'), text: z.string() });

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
