import { z } from 'zod';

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
