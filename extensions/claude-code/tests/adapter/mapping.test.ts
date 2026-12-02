import { describe, expect, test } from 'bun:test';
import { checkVersion } from '@edgar/runtime';
import { readFile } from 'node:fs/promises';
import { readClaudeLine } from '../../src/adapter/events';
import { claudeCodeFailure, minimumVersion } from '../../src/adapter/mapping';

const captured =
  (await readFile(new URL('../fixtures/streams/auth.captured.jsonl', import.meta.url), 'utf8'))
    .trim()
    .split('\n')
    .at(-1) ?? '';

/**
 * Builds a result line in the captured shape with another API error; only the 401 was produced live.
 * @param status The API status.
 * @param type The API error type.
 * @param result The CLI's result text.
 * @returns The line.
 */
function resultLine(status: number, type: string, result: string): string {
  const shape: unknown = JSON.parse(captured);
  return JSON.stringify({
    ...(typeof shape === 'object' ? shape : {}),
    api_error_status: status,
    api_error_type: type,
    result,
  });
}

describe('Claude Code mapping', () => {
  test.each([
    [captured, 'error_runtime_unauthenticated', 'permanent'],
    [
      resultLine(429, 'rate_limit_error', 'API Error: Rate limited'),
      'error_runtime_rate_limited',
      'temporary',
    ],
    [
      resultLine(529, 'overloaded_error', 'API Error: Overloaded'),
      'error_runtime_overloaded',
      'temporary',
    ],
    [
      resultLine(400, 'invalid_request_error', 'Prompt is too long'),
      'error_runtime_context_too_long',
      'permanent',
    ],
    [
      resultLine(
        402,
        'budget_stopped',
        'API Error: 402 {"type":"error","error":{"type":"budget_stopped","message":"the session or run reached its spending cap"}}',
      ),
      'error_runtime_budget_stopped',
      'permanent',
    ],
    [
      resultLine(500, 'api_error', 'Internal server error'),
      'error_runtime_unexpected',
      'permanent',
    ],
  ])('maps the result line to %#', (line, code, retry) => {
    expect(readClaudeLine(line, 'shell').ended).toMatchObject({
      outcome: 'failed',
      failure: { code, retry },
    });
  });

  test('a resume whose conversation Claude Code no longer has is a lost conversation, which the step starts again fresh', () => {
    const shape: unknown = JSON.parse(captured);
    const line = JSON.stringify({
      ...(typeof shape === 'object' ? shape : {}),
      subtype: 'error_during_execution',
      is_error: true,
      num_turns: 0,
      result: undefined,
      api_error_type: undefined,
      errors: ['No conversation found with session ID: 00000000-0000-4000-8000-000000000021'],
    });
    expect(readClaudeLine(line, 'shell').ended).toMatchObject({
      outcome: 'failed',
      failure: { code: 'error_runtime_conversation_lost', retry: 'permanent', progress: 'refused' },
    });
  });

  test.each([
    [['API Error: 529 {"type":"overloaded_error"}'], 'error_runtime_overloaded', 'temporary'],
    [['API Error: 429 rate_limit_error'], 'error_runtime_rate_limited', 'temporary'],
    [['The tool runner stopped'], 'error_runtime_unexpected', 'permanent'],
    [
      [
        "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup).",
      ],
      'error_runtime_refused',
      'permanent',
    ],
    [
      ['API Error: 400 Output blocked by content filtering policy'],
      'error_runtime_refused',
      'permanent',
    ],
  ])(
    'a run that stopped during execution is classified by the errors it lists: %p',
    (errors, code, retry) => {
      const line = JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors,
      });
      const ended = readClaudeLine(line, 'shell').ended;
      expect(ended).toMatchObject({ outcome: 'failed', failure: { code, retry } });
      expect(ended).toMatchObject({
        failure: { vendorCode: `error_during_execution: ${errors.join(': ')}` },
      });
    },
  );

  test('keeps the raw text as the vendor code', () => {
    expect(
      claudeCodeFailure('authentication_error: Invalid API key · Fix external API key'),
    ).toMatchObject({
      provider: 'claude-code',
      vendorCode: 'authentication_error: Invalid API key · Fix external API key',
    });
  });

  test.each([
    ['2.1.332 (Claude Code)', true],
    ['2.2.0 (Claude Code)', true],
    ['2.1.331 (Claude Code)', false],
    ['garbage', false],
  ])('version %p is supported: %p', (output, supported) => {
    expect(checkVersion('claude-code', 'claude', output, minimumVersion).ok).toBe(supported);
  });
});
