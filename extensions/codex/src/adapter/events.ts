import { fromThrowing } from '@edgar/core';
import {
  inputSha256,
  toolSummary,
  vendorExcerpt,
  type LineRead,
  type RuntimeEvent,
} from '@edgar/runtime';
import { z } from 'zod';
import { codexFailure } from './mapping';

const item = z.union([
  z.object({ id: z.string(), type: z.literal('agent_message'), text: z.string() }),
  z.object({
    id: z.string(),
    type: z.literal('command_execution'),
    command: z.string(),
    aggregated_output: z.string().nullish(),
    exit_code: z.int().nullish(),
    status: z.string(),
  }),
  z.object({
    id: z.string(),
    type: z.literal('file_change'),
    changes: z.array(z.unknown()),
    status: z.string(),
  }),
]);

const line = z.union([
  z.object({ type: z.enum(['item.started', 'item.completed']), item: z.unknown() }),
  z.object({ type: z.literal('turn.completed') }),
  z.object({ type: z.literal('turn.failed'), error: z.object({ message: z.string() }) }),
]);

/**
 * Maps one item event; Codex has no pre-tool hook, so a call is journaled when it starts and when it ends.
 * @param phase Whether the item started or completed.
 * @param value The item.
 * @returns The events.
 */
function itemEvents(
  phase: 'item.started' | 'item.completed',
  value: unknown,
): readonly RuntimeEvent[] {
  const parsed = item.safeParse(value);
  if (!parsed.success) return [];
  const data = parsed.data;
  if (data.type === 'agent_message')
    return phase === 'item.completed' && data.text !== ''
      ? [{ type: 'model.text', text: data.text }]
      : [];
  const tool = data.type === 'command_execution' ? 'shell.readonly' : 'fs.edit';
  if (phase === 'item.started') {
    const summary = toolSummary(
      data.type === 'command_execution' ? { command: data.command } : data.changes[0],
    );
    return [
      {
        type: 'tool.requested',
        callId: data.id,
        tool,
        inputSha256: inputSha256(data.type === 'command_execution' ? data.command : data.changes),
        idempotent: false,
        ...(summary === undefined ? {} : { summary }),
      },
    ];
  }
  const succeeded =
    data.status === 'completed' && (data.type !== 'command_execution' || data.exit_code === 0);
  if (succeeded) return [{ type: 'tool.result', callId: data.id, status: 'ok', artifact: null }];
  const excerpt = vendorExcerpt(
    data.type === 'command_execution' ? (data.aggregated_output ?? '') : '',
  );
  return [
    {
      type: 'tool.result',
      callId: data.id,
      status: 'error',
      artifact: null,
      ...(excerpt === undefined ? {} : { excerpt }),
    },
  ];
}

/**
 * Reads one line of `codex exec --json`; usage is not read here, the proxy records it, and a top-level `error` line is a retry notice, not the end.
 * @param text The line.
 * @returns Its events and, on the last line, how the turn ended.
 */
export function readCodexLine(text: string): LineRead {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const parsed = line.safeParse(json.ok ? json.value : undefined);
  if (!parsed.success) return { events: [], ended: null };
  const data = parsed.data;
  if ('item' in data) return { events: itemEvents(data.type, data.item), ended: null };
  if ('error' in data)
    return { events: [], ended: { outcome: 'failed', failure: codexFailure(data.error.message) } };
  return { events: [], ended: { outcome: 'completed' } };
}
