import { describe, expect, test } from 'bun:test';
import { aikido } from '../src/index';

describe('aikido', () => {
  test('defaults to every severity, no cap, no routing map, pentests as the only placeless type and no write to Aikido', () => {
    expect(aikido.definition.options.parse({})).toEqual({
      region: 'eu',
      locations: {},
      minSeverity: 'low',
      placelessTypes: ['ai_pentest'],
      upstream: false,
    });
  });

  test.each([
    ['a severity Aikido does not use', { minSeverity: 'urgent' }],
    ['a cap of zero', { maxPerPoll: 0 }],
    ['an empty project name', { locations: { 'acme/web': ' ' } }],
    ['an unknown option', { severity: 'low' }],
    ['an empty placeless type', { placelessTypes: [' '] }],
    ['an upstream that is not true or false', { upstream: 'yes' }],
  ])('refuses %s', (_case, options) => {
    expect(aikido.definition.options.safeParse(options).success).toBe(false);
  });
});
