import { describe, expect, test } from 'bun:test';
import { vanta } from '../src/index';

describe('vanta', () => {
  test('takes the tests and the reason of internal pull requests with upstream and internal repositories', () => {
    const internalPulls = { tests: ['github-pr-approvals'], reason: 'Internal tooling.' };
    const options = { upstream: true, internalRepositories: ['acme/tools'], internalPulls };
    expect(vanta.definition.options.parse(options)).toMatchObject({ internalPulls });
    expect(vanta.definition.hosts).toEqual(['api.vanta.com', 'api.github.com']);
  });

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
    [
      'internal pull requests without upstream',
      {
        internalRepositories: ['acme/tools'],
        internalPulls: { tests: ['t'], reason: 'Internal.' },
      },
    ],
    [
      'internal pull requests without an internal repository',
      { upstream: true, internalPulls: { tests: ['t'], reason: 'Internal.' } },
    ],
    [
      'internal pull requests without a test',
      {
        upstream: true,
        internalRepositories: ['acme/tools'],
        internalPulls: { tests: [], reason: 'Internal.' },
      },
    ],
  ])('refuses %s', (_case, options) => {
    expect(vanta.definition.options.safeParse(options).success).toBe(false);
  });
});
