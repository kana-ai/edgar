import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { readClaudeLine } from '../../src/adapter/events';

const fixture = async (name: string): Promise<string[]> =>
  (await readFile(new URL(`../fixtures/streams/${name}`, import.meta.url), 'utf8'))
    .trim()
    .split('\n');
const tool = await fixture('tool.captured.jsonl');
const auth = await fixture('auth.captured.jsonl');

describe('Claude Code stream-json events', () => {
  test.each([
    ['mcp__edgar__vendor__look', 'vendor__look', true],
    ['mcp__other__vendor__look', 'claude:mcp__other__vendor__look', false],
    ['Grep', 'fs.search', true],
    ['Edit', 'fs.edit', false],
  ])('reads a call of %s as %s, idempotent: %p', (name, tool, idempotent) => {
    const use = { type: 'tool_use', id: 'toolu_01', name, input: {} };
    const line = JSON.stringify({ type: 'assistant', message: { content: [use] } });
    expect(readClaudeLine(line, 'shell').events).toMatchObject([{ tool, idempotent }]);
  });

  test('maps a captured tool turn to the requested call, its result and the text, then completed', () => {
    const read = tool.map((line) => readClaudeLine(line, 'shell'));
    expect(
      read
        .flatMap((entry) => entry.events)
        .map((event) =>
          event.type === 'tool.requested'
            ? [event.type, event.tool, event.idempotent]
            : event.type === 'tool.result'
              ? [event.type, event.status]
              : event.type === 'model.text'
                ? [event.type, event.text]
                : [event.type],
        ),
    ).toEqual([
      ['tool.requested', 'fs.read', true],
      ['tool.result', 'ok'],
      ['model.text', 'banana'],
    ]);
    expect(read.map((entry) => entry.ended).filter((ended) => ended !== null)).toEqual([
      { outcome: 'completed' },
    ]);
  });

  test('the captured call carries a summary of what it read', () => {
    const events = tool.flatMap((line) => readClaudeLine(line, 'shell').events);
    expect(events.find((event) => event.type === 'tool.requested')).toMatchObject({
      summary: '/work/note.txt',
    });
  });

  test('a call with no input to show has no summary', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }] },
    });
    const events = readClaudeLine(line, 'shell').events;
    expect(events.map((event) => [event.type, 'summary' in event])).toEqual([
      ['tool.requested', false],
    ]);
  });

  test('the call and its result share the captured tool use id', () => {
    const events = tool.flatMap((line) => readClaudeLine(line, 'shell').events);
    const ids = events.flatMap((event) =>
      event.type === 'tool.requested' || event.type === 'tool.result' ? [event.callId] : [],
    );
    expect(new Set(ids).size).toBe(1);
  });

  test('a captured bad key ends the turn unauthenticated', () => {
    expect(
      auth.map((line) => readClaudeLine(line, 'shell').ended).filter((ended) => ended !== null),
    ).toMatchObject([
      { outcome: 'failed', failure: { code: 'error_runtime_unauthenticated', retry: 'permanent' } },
    ]);
  });

  test.each(['not json', '{"type":"result"}', '{"type":"rate_limit_event"}'])(
    'ignores the line %p',
    (line) => {
      expect(readClaudeLine(line, 'shell')).toEqual({ events: [], ended: null });
    },
  );

  test('a failed tool result keeps a redacted excerpt of its output; a good one keeps none', () => {
    const line = tool.find((entry) => entry.includes('"tool_result"')) ?? '';
    const failed = (content: unknown) =>
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ tool_use_id: 'toolu_1', type: 'tool_result', is_error: true, content }],
        },
      });
    expect(readClaudeLine(line, 'shell').events).toEqual([
      { type: 'tool.result', callId: 'toolu_redacted2', status: 'ok', artifact: null },
    ]);
    expect(readClaudeLine(failed('File does not exist.'), 'shell').events).toEqual([
      {
        type: 'tool.result',
        callId: 'toolu_1',
        status: 'error',
        artifact: null,
        excerpt: 'File does not exist.',
      },
    ]);
    const parts = [{ type: 'text', text: `Exit code 1\nBearer ${'x'.repeat(20)}` }];
    expect(readClaudeLine(failed(parts), 'shell').events).toMatchObject([
      { status: 'error', excerpt: 'Exit code 1 [redacted]' },
    ]);
    expect(readClaudeLine(failed(''), 'shell').events).toEqual([
      { type: 'tool.result', callId: 'toolu_1', status: 'error', artifact: null },
    ]);
  });

  test('a turn that fails in a way Edgar does not classify keeps what Claude Code said', () => {
    const line = JSON.stringify({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'API Error: 500 Internal server error',
      api_error_type: 'api_error',
    });
    expect(readClaudeLine(line, 'shell').ended).toMatchObject({
      outcome: 'failed',
      failure: {
        code: 'error_runtime_unexpected',
        message:
          'claude-code failed in a way Edgar does not classify. claude-code said: api_error: API Error: 500 Internal server error',
      },
    });
  });

  test('a max-turns result is incomplete output', () => {
    expect(
      readClaudeLine('{"type":"result","subtype":"error_max_turns","is_error":true}', 'shell')
        .ended,
    ).toEqual({
      outcome: 'output_incomplete',
    });
  });
});
