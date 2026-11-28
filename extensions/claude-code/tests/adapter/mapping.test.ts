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
