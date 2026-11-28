import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { Secret, secret } from '../../src/index';

const canary = 'canary-7f3a9c41d2';

describe('Secret', () => {
  test('never prints its value, in JSON, strings, templates or inspected values', () => {
    const planted = new Secret(canary);
    const outputs = [
      JSON.stringify({ planted }),
      String(planted),
      [planted, planted].join(' '),
      Bun.inspect(planted),
      Bun.inspect({ nested: { planted } }),
      JSON.stringify(Object.entries(planted)),
    ];
    expect(outputs.filter((output) => output.includes(canary))).toEqual([]);
    expect(String(planted)).toBe('[secret]');
  });

  test('gives its value to reveal only', () => {
    expect(new Secret(canary).reveal()).toBe(canary);
  });
});

describe('secret', () => {
  test('parses a variable into a Secret inside an environment schema', () => {
    const parsed = z.object({ TOKEN: secret }).parse({ TOKEN: canary });
    expect(parsed.TOKEN).toBeInstanceOf(Secret);
    expect(parsed.TOKEN.reveal()).toBe(canary);
  });

  test('refuses an empty value without echoing it', () => {
    const parsed = z.object({ TOKEN: secret }).safeParse({ TOKEN: '' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.code)).toEqual(['too_small']);
  });
});
