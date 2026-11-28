import { describe, expect, test } from 'bun:test';
import { uptimerobot } from '../src/index';

describe('uptimerobot', () => {
  test('defaults to no skipped monitor and no down delay', () => {
    expect(uptimerobot.definition.options.parse({})).toEqual({ skip: [], downAfterSeconds: 0 });
  });

  test.each([
    ['a negative delay', { downAfterSeconds: -1 }],
    ['a delay over a day', { downAfterSeconds: 86_401 }],
    ['an empty skip entry', { skip: [' '] }],
  ])('refuses %s', (_case, options) => {
    expect(uptimerobot.definition.options.safeParse(options).success).toBe(false);
  });
});
