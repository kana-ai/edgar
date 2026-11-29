import { describe, expect, test } from 'bun:test';
import { vanta } from '../src/index';

describe('vanta', () => {
  test('defaults to no routing map, no internal repository and no write to Vanta', () => {
    expect(vanta.definition.options.parse({})).toEqual({
      assets: {},
      internalRepositories: [],
      upstream: false,
    });
  });

  test.each([
    ['an internal repository that is not owner/name', { internalRepositories: ['tools'] }],
    ['an empty project name', { assets: { 'acme/web': '' } }],
    ['an unknown option', { closeFixed: true }],
    ['an upstream that is not true or false', { upstream: 'yes' }],
  ])('refuses %s', (_case, options) => {
    expect(vanta.definition.options.safeParse(options).success).toBe(false);
  });
});
