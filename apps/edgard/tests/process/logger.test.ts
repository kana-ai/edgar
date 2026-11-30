import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { createLogger } from '../../src/process/logger';

/**
 * Logs one line and reads it back.
 * @param message The message.
 * @param fields The fields.
 * @returns The parsed line.
 */
function logged(message: string, fields: Readonly<Record<string, unknown>>): unknown {
  const lines: string[] = [];
  createLogger((line) => {
    lines.push(line);
  }).log('warn', message, fields);
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? '');
}

describe('createLogger', () => {
  test.each([
    ['a Slack bot token', 'xoxb-1234567890-abcdef'],
    ['a Slack app token', 'xapp-1-A0123456-7890-abcdef'],
    ['a Slack user token', 'xoxp-1234567890-abcdef'],
    ['a GitHub token', `ghp_${'C'.repeat(36)}`],
    ['a GitHub app token', `ghs_${'C'.repeat(36)}`],
    ['a GitHub fine-grained token', `github_pat_${'D'.repeat(22)}_${'d'.repeat(59)}`],
    ['an Anthropic key', `sk-ant-api03-${'A'.repeat(40)}`],
    ['an OpenAI key', `sk-proj-${'B'.repeat(40)}`],
    ['a Linear key', `lin_api_${'E'.repeat(40)}`],
    ['a bearer header', 'Bearer abcdefghijklmnopqrstuvwxyz'],
  ])('never writes %s passed in a field by mistake', (_name, key) => {
    expect(
      logged('sent', { header: `use ${key} now`, nested: { list: [key] }, count: 3 }),
    ).toMatchObject({
      level: 'warn',
      message: 'sent',
      header: 'use [redacted] now',
      nested: { list: ['[redacted]'] },
      count: 3,
    });
  });

  test("never writes a URL's password, in a field or the message", () => {
    const url = 'postgres://edgar:hunter2@db.example.com/edgar';
    expect(logged(`connect ${url}`, { url })).toMatchObject({
      message: 'connect postgres://edgar:[redacted]@db.example.com/edgar',
      url: 'postgres://edgar:[redacted]@db.example.com/edgar',
    });
  });

  test('still writes a Secret and a date as their JSON', () => {
    const at = new Date('2026-01-02T03:04:05.000Z');
    expect(logged('read', { token: new Secret('plain-value'), at })).toMatchObject({
      token: '[secret]',
      at: '2026-01-02T03:04:05.000Z',
    });
  });

  test("never writes the workspace's own secret values once it is told them, though they have no known shape", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    logger.hide(['plain-workspace-value', '']);
    logger.log('warn', 'sent plain-workspace-value', { detail: 'x plain-workspace-value y' });
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      message: 'sent [redacted]',
      detail: 'x [redacted] y',
    });
  });

  test('writes ordinary fields as they are', () => {
    expect(logged('feed polled', { feed: 'linear', items: 2, code: 'error_x' })).toMatchObject({
      level: 'warn',
      message: 'feed polled',
      feed: 'linear',
      items: 2,
      code: 'error_x',
    });
  });
});
