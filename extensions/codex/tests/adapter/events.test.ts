import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { readCodexLine } from '../../src/adapter/events';

const fixture = async (name: string): Promise<string[]> =>
  (await readFile(new URL(`../fixtures/streams/${name}`, import.meta.url), 'utf8'))
    .trim()
    .split('\n');
const exec = await fixture('exec.captured.jsonl');
const auth = await fixture('auth.captured.jsonl');

describe('codex exec --json events', () => {
  test.each([
    [
      { id: 'i1', type: 'command_execution', command: 'cat   note.txt', status: 'in_progress' },
      'cat note.txt',
    ],
    [
      {
        id: 'i2',
        type: 'file_change',
        changes: [{ path: 'src/a.ts', kind: 'update' }],
        status: 'in_progress',
      },
      'src/a.ts',
    ],
    [{ id: 'i3', type: 'file_change', changes: [], status: 'in_progress' }, undefined],
  ])('a started call says what it works on: %o', (item, summary) => {
    const [event] = readCodexLine(JSON.stringify({ type: 'item.started', item })).events;
    expect(event?.type === 'tool.requested' ? event.summary : 'not a request').toBe(summary);
  });

  test('maps a captured turn to its command, the result and the text, then completed', () => {
    const read = exec.map(readCodexLine);
    expect(
      read
        .flatMap((entry) => entry.events)
        .map((event) =>
          event.type === 'tool.requested'
            ? [event.type, event.callId, event.tool]
            : event.type === 'tool.result'
              ? [event.type, event.callId, event.status]
              : event.type === 'model.text'
                ? [event.type, event.text]
                : [event.type],
        ),
    ).toEqual([
      ['model.text', "Got it—I'll read `note.txt` and then reply with just its first word."],
      ['tool.requested', 'item_3', 'shell.readonly'],
      ['tool.result', 'item_3', 'ok'],
      ['model.text', 'banana'],
    ]);
    expect(read.map((entry) => entry.ended).filter((ended) => ended !== null)).toEqual([
      { outcome: 'completed' },
    ]);
  });

  test('a captured bad key ends once, at turn.failed, unauthenticated; the retry notices before it do not end the turn', () => {
    const ended = auth.map((line) => readCodexLine(line).ended);
    expect(ended.findIndex((entry) => entry !== null)).toBe(auth.length - 1);
    expect(ended.at(-1)).toMatchObject({
      outcome: 'failed',
      failure: { code: 'error_runtime_unauthenticated', retry: 'permanent' },
    });
  });

  test.each([
    [
      'unexpected status 429 Too Many Requests: Rate limit reached for gpt-5.4-nano',
      'error_runtime_rate_limited',
    ],
    ['unexpected status 503 Service Unavailable', 'error_runtime_overloaded'],
    ['Your input exceeds the context window of this model.', 'error_runtime_context_too_long'],
    [
      'unexpected status 402 Payment Required: {"type":"error","error":{"type":"budget_stopped"}}',
      'error_runtime_budget_stopped',
    ],
    ['something nobody has seen', 'error_runtime_unexpected'],
  ])('maps a turn.failed in the captured shape with %p', (message, code) => {
    expect(
      readCodexLine(JSON.stringify({ type: 'turn.failed', error: { message } })).ended,
    ).toMatchObject({ outcome: 'failed', failure: { code } });
  });

  test('a failed command keeps a redacted excerpt of its output; one that passed keeps none', () => {
    const done = (exitCode: number, output: string) =>
      readCodexLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'item_9',
            type: 'command_execution',
            command: "/bin/zsh -lc 'bun test'",
            aggregated_output: output,
            exit_code: exitCode,
            status: exitCode === 0 ? 'completed' : 'failed',
          },
        }),
      ).events;
    expect(done(1, 'error: expected 1\n  received 2\n')).toEqual([
      {
        type: 'tool.result',
        callId: 'item_9',
        status: 'error',
        artifact: null,
        excerpt: 'error: expected 1 received 2',
      },
    ]);
    expect(done(0, 'all good')).toEqual([
      { type: 'tool.result', callId: 'item_9', status: 'ok', artifact: null },
    ]);
  });

  test('a turn.failed Edgar does not classify keeps what Codex said', () => {
    const message = 'stream disconnected before completion';
    expect(
      readCodexLine(JSON.stringify({ type: 'turn.failed', error: { message } })).ended,
    ).toMatchObject({
      failure: {
        code: 'error_runtime_unexpected',
        message: `codex failed in a way Edgar does not classify. codex said: ${message}`,
      },
    });
  });

  test.each([
    'not json',
    '{"type":"thread.started"}',
    '{"type":"error","message":"Reconnecting... 1/5"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"x"}}',
  ])('does not end the turn on %p', (line) => {
    expect(readCodexLine(line)).toEqual({ events: [], ended: null });
  });
});
