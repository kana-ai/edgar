import { describe, expect, test } from 'bun:test';
import { vanta } from '../src/index';

describe('vanta', () => {
  test('defaults to no routing map and no internal repository', () => {
    expect(vanta.definition.options.parse({})).toEqual({ assets: {}, internalRepositories: [] });
  });

  test.each([
    ['an internal repository that is not owner/name', { internalRepositories: ['tools'] }],
    ['an empty project name', { assets: { 'acme/web': '' } }],
    ['an unknown option', { closeFixed: true }],
  ])('refuses %s', (_case, options) => {
    expect(vanta.definition.options.safeParse(options).success).toBe(false);
  });
});
