import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { vanta } from '../src/index';

const vantaVariables = { VANTA_CLIENT_ID: 'client-1', VANTA_CLIENT_SECRET: 'secret-1' };

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const app = {
  GITHUB_APP_ID: '123456',
  GITHUB_APP_INSTALLATION_ID: '42',
  GITHUB_APP_PRIVATE_KEY: privateKey.replaceAll('\n', '\\n'),
};

/**
 * Lists the paths of the issues a mount's variables get.
 * @param variables The GitHub variables, beside Vanta's own.
 * @returns One path per issue, empty when they parse.
 */
function issuesOf(variables: Record<string, string>): string[] {
  const parsed = vanta.definition.environment.safeParse({ ...vantaVariables, ...variables });
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join('.'));
}

describe('vanta', () => {
  test('signs in to GitHub with no variable, the token, or the three App variables', () => {
    expect(issuesOf({})).toEqual([]);
    expect(issuesOf({ GITHUB_TOKEN: 'ghp_token' })).toEqual([]);
    expect(issuesOf(app)).toEqual([]);
  });

  test.each([
    ['the token and the App', { GITHUB_TOKEN: 'ghp_token', ...app }, ['GITHUB_TOKEN']],
    [
      'part of the App',
      { GITHUB_APP_ID: '123456' },
      ['GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY'],
    ],
    [
      'an App key that is not one',
      { ...app, GITHUB_APP_PRIVATE_KEY: 'not a key' },
      ['GITHUB_APP_PRIVATE_KEY'],
    ],
  ])('refuses %s as the GitHub sign-in', (_case, variables, paths) => {
    expect(issuesOf(variables)).toEqual(paths);
  });

  test('takes the tests and the reason of internal pull requests with upstream and internal repositories', () => {
    const internalPulls = { tests: ['github-pr-approvals'], reason: 'Internal tooling.' };
    const options = { upstream: true, internalRepositories: ['acme/tools'], internalPulls };
    expect(vanta.definition.options.parse(options)).toMatchObject({ internalPulls });
    expect(vanta.definition.hosts).toEqual(['api.vanta.com', 'api.github.com']);
  });

  test('takes plain host names as the websites a live check may reach', () => {
    expect(vanta.definition.options.parse({ websites: ['example.com'] })).toMatchObject({
      websites: ['example.com'],
    });
  });

  test('defaults to no routing map, no internal repository and no write to Vanta', () => {
    expect(vanta.definition.options.parse({})).toEqual({
      assets: {},
      internalRepositories: [],
      upstream: false,
      websites: [],
    });
  });

  test.each([
    ['an internal repository that is not owner/name', { internalRepositories: ['tools'] }],
    ['an empty project name', { assets: { 'acme/web': '' } }],
    ['an unknown option', { closeFixed: true }],
    ['a website with a scheme', { websites: ['https://example.com'] }],
    ['a website that is an IP address', { websites: ['203.0.113.10'] }],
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
