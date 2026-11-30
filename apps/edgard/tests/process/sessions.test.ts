import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import type { LogSource } from '@edgar/core';
import {
  gitOptions,
  projectLogs,
  projectStageProblems,
  workflowKnobProblems,
} from '../../src/process/sessions';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/**
 * Asks the git options' credential source for a token.
 * @param options The git port's options.
 * @returns The token, or the error code, or undefined when there are no credentials.
 */
async function tokenOf(options: ReturnType<typeof gitOptions>): Promise<string | undefined> {
  const token = await options.credentials?.token();
  return token === undefined ? undefined : token.ok ? token.value.reveal() : token.error.code;
}

describe('gitOptions', () => {
  test('hands git GITHUB_TOKEN for github.com as x-access-token', async () => {
    const options = gitOptions({ GITHUB_TOKEN: 'ghp_token' }, () =>
      Promise.reject(new Error('unused')),
    );
    expect([options.credentials?.host, options.credentials?.username]).toEqual([
      'github.com',
      'x-access-token',
    ]);
    expect(await tokenOf(options)).toBe('ghp_token');
  });

  test('hands git an installation token of the GitHub App, asked for when git needs it', async () => {
    const asked: string[] = [];
    const options = gitOptions(
      {
        GITHUB_APP_ID: '123456',
        GITHUB_APP_INSTALLATION_ID: '42',
        GITHUB_APP_PRIVATE_KEY: privateKey,
      },
      (url) => {
        asked.push(url);
        const body = { token: 'ghs_installation', expires_at: '2099-01-01T00:00:00Z' };
        return Promise.resolve(Response.json(body, { status: 201 }));
      },
    );
    expect(asked).toEqual([]);
    expect(await tokenOf(options)).toBe('ghs_installation');
    expect(asked).toEqual(['https://api.github.com/app/installations/42/access_tokens']);
  });

  test('gives git no credentials when no sign-in is set or both are', async () => {
    const unused = () => Promise.reject(new Error('unused'));
    expect(gitOptions({}, unused)).toEqual({});
    const both = { GITHUB_TOKEN: 'ghp_token', GITHUB_APP_ID: '1' };
    expect(await tokenOf(gitOptions(both, unused))).toBeUndefined();
  });
});

describe('projectLogs', () => {
  const source: LogSource = { read: () => Promise.reject(new Error('unused')) };
  const investigate = [
    { source: 'docker', tracker: 'linear' },
    { source: 'uptime', tracker: 'linear' },
  ];
  const projects = [
    { file: { project: { name: 'shop' }, repositories: [{ private: true }], investigate } },
    { file: { project: { name: 'site' }, repositories: [{ private: true }], investigate: [] } },
    { file: { project: { name: 'blog' }, repositories: [{ private: false }], investigate } },
  ];

  test("gives a project the sources its [[investigate]] entries read that have a logs slot, and no other project's", () => {
    const logs = projectLogs(projects, new Map([['docker', source]]));
    expect(logs('shop')).toEqual([{ source: 'docker', tracker: 'linear', logs: source }]);
    expect([logs('site'), logs('gone')]).toEqual([[], []]);
  });

  test('gives a public project no log source, so its public pull request never shows a log line', () => {
    expect(projectLogs(projects, new Map([['docker', source]]))('blog')).toEqual([]);
  });
});

describe('projectStageProblems', () => {
  const running = { approval: 'none', enabled: true } as const;

  test('stops the start on a stage agent no AGENT.md defines, and on a required stage turned off', () => {
    const projects = [
      { file: { project: { name: 'shop' }, stages: { review: { ...running, agent: 'ghost' } } } },
      { file: { project: { name: 'site' }, stages: { plan: { ...running, enabled: false } } } },
    ];
    expect(
      projectStageProblems(projects, new Set(['reviewer'])).map((found) => found.code),
    ).toEqual(['error_stage_agent_unknown', 'error_stage_required']);
  });

  test('lets a project start whose stage agents are loaded', () => {
    const projects = [
      {
        file: { project: { name: 'shop' }, stages: { review: { ...running, agent: 'reviewer' } } },
      },
    ];
    expect(projectStageProblems(projects, new Set(['reviewer']))).toEqual([]);
  });
});

describe('workflowKnobProblems', () => {
  test('stops the start on a knob edgar.toml or a project file sets that card.to-pr does not take', () => {
    const workspace = {
      file: { workflows: { 'card.to-pr': { branch_prefix: 'bot/' } } },
      projects: [
        {
          file: {
            project: { name: 'shop' },
            workflows: { 'card.to-pr': { review_growth_ratio: 0 } },
          },
        },
      ],
    };
    const found = workflowKnobProblems(workspace);
    expect(found.map((entry) => entry.code)).toEqual([
      'error_workflow_knob_invalid',
      'error_workflow_knob_invalid',
    ]);
    expect(found[1]?.message).toContain('projects/shop/edgar.toml');
  });

  test('lets a workspace start whose knobs card.to-pr takes', () => {
    const workspace = {
      file: { workflows: { 'card.to-pr': { review_growth_ratio: 2 } } },
      projects: [
        {
          file: {
            project: { name: 'shop' },
            workflows: { 'card.to-pr': { review_extra_files: 4 } },
          },
        },
      ],
    };
    expect(workflowKnobProblems(workspace)).toEqual([]);
  });
});
