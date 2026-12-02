import { fromThrowing } from '@edgar/core';
import {
  conversationLost,
  inputSha256,
  type LineRead,
  type RuntimeEvent,
  toolSummary,
  vendorExcerpt,
} from '@edgar/runtime';
import { z } from 'zod';
import { claudeReadOnly, guardToolOf } from '../admission/tools';
import { claudeCodeFailure } from './mapping';

const block = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.unknown() }),
  z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    is_error: z.boolean().optional(),
    content: z
      .union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))])
      .optional(),
  }),
]);

const line = z.union([
  z.object({
    type: z.enum(['assistant', 'user']),
    message: z.object({ content: z.union([z.array(z.unknown()), z.string()]) }),
  }),
  z.object({
    type: z.literal('result'),
    subtype: z.string(),
    is_error: z.boolean(),
    result: z.string().optional(),
    api_error_type: z.string().nullish(),
    errors: z.array(z.string().max(2_000)).max(50).optional(),
  }),
]);

/** Nothing to report on this line. */
const quiet: LineRead = { events: [], ended: null };

/**
 * Maps one content block to an event; blocks with nothing to journal, like thinking, map to none.
 * @param value The block.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns The events.
 */
function blockEvents(value: unknown, shellTool: string): readonly RuntimeEvent[] {
  const parsed = block.safeParse(value);
  if (!parsed.success) return [];
  const data = parsed.data;
  if (data.type === 'text')
    return data.text === '' ? [] : [{ type: 'model.text', text: data.text }];
  if (data.type === 'tool_use') {
    const summary = toolSummary(data.input);
    return [
      {
        type: 'tool.requested',
        callId: data.id,
        tool: guardToolOf(data.name, shellTool),
        inputSha256: inputSha256(data.input),
        idempotent: claudeReadOnly.has(data.name),
        ...(summary === undefined ? {} : { summary }),
      },
    ];
  }
  if (data.is_error !== true)
    return [{ type: 'tool.result', callId: data.tool_use_id, status: 'ok', artifact: null }];
  const output =
    typeof data.content === 'string'
      ? data.content
      : (data.content ?? []).map((part) => part.text ?? '').join('\n');
  const excerpt = vendorExcerpt(output);
  return [
    {
      type: 'tool.result',
      callId: data.tool_use_id,
      status: 'error',
      artifact: null,
      ...(excerpt === undefined ? {} : { excerpt }),
    },
  ];
}

/**
 * Reads one line of `claude -p --output-format stream-json`.
 * @param text The line.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns Its events and, on the result line, how the turn ended.
 */
export function readClaudeLine(text: string, shellTool: string): LineRead {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  return json.ok ? readClaudeMessage(json.value, shellTool) : quiet;
}

/**
 * Reads one Claude Code message, the same shape on the CLI's stream and from the Agent SDK; usage is not read here, the proxy records it.
 * @param value The message.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns Its events and, on the result message, how the turn ended.
 */
export function readClaudeMessage(value: unknown, shellTool: string): LineRead {
  const parsed = line.safeParse(value);
  if (!parsed.success) return quiet;
  const data = parsed.data;
  if (data.type !== 'result') {
    const content = typeof data.message.content === 'string' ? [] : data.message.content;
    return { events: content.flatMap((value) => blockEvents(value, shellTool)), ended: null };
  }
  if (!data.is_error && data.subtype === 'success')
    return { events: [], ended: { outcome: 'completed' } };
  if (data.subtype === 'error_max_turns')
    return { events: [], ended: { outcome: 'output_incomplete' } };
  if ((data.errors ?? []).some((said) => said.startsWith('No conversation found')))
    return { events: [], ended: { outcome: 'failed', failure: conversationLost('claude-code') } };
  return {
    events: [],
    ended: {
      outcome: 'failed',
      failure: claudeCodeFailure(
        [data.api_error_type, data.result ?? data.subtype, ...(data.errors ?? [])]
          .filter(Boolean)
          .join(': '),
      ),
    },
  };
}
