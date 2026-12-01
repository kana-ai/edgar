import { routes } from '@edgar/contracts';
import { defineExtension, environmentSecrets, ok, type Authentication } from '@edgar/core';
import type { Check } from '@edgar/doctor';
import { builtInExtensions, builtInNames } from '@edgar/extensions';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createExtensions } from '../../src/handlers/extensions';
import { contextOf } from './seed';

const accepting: Authentication = async () => ok({ subject: 's', email: 'ada@example.com' });
const tracker = defineExtension({
  name: 'tracker',
  version: '2.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ TRACKER_TOKEN: z.string().min(1), TRACKER_URL: z.string().optional() }),
  authentication: () => accepting,
  skills: [],
  screens: [{ id: 'board', label: 'Board', icon: 'Task01Icon', role: 'viewer' }],
});
const plain = defineExtension({
  name: 'plain',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
});
const vault = defineExtension({
  name: 'vault',
  version: '0.2.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  secrets: ({ environment }) => environmentSecrets(environment),
});
const mounts = [
  tracker(undefined, { id: 'work', environment: { TRACKER_TOKEN: 'WORK_TOKEN' } }),
  plain(),
];

/**
 * Lists the extensions with the doctor answering the given checks.
 * @param checks The doctor's checks.
 * @returns The extensions route's answer, parsed by its contract.
 */
async function listWith(
  checks: readonly Check[],
  page: { readonly cursor?: string; readonly limit: number } = { limit: 50 },
) {
  const extensions = createExtensions({
    mounts,
    runDoctor: async () => ({ root: '/srv/edgar', ok: true, checks }),
  });
  const answer = await extensions(
    page,
    await contextOf('vic@example.com', { default_role: 'viewer' }),
  );
  return answer.ok ? routes.extensions.output.parse(answer.value) : answer;
}

describe('extensions', () => {
  test('names a secret store among what a mount provides', async () => {
    const extensions = createExtensions({
      mounts: [vault()],
      runDoctor: async () => ({ root: '/srv/edgar', ok: true, checks: [] }),
    });
    const answer = await extensions(
      { limit: 50 },
      await contextOf('vic@example.com', { default_role: 'viewer' }),
    );
    expect(answer.ok ? answer.value.mounts.map((mount) => mount.capabilities) : answer).toEqual([
      ['secrets'],
    ]);
  });

  test('lists every mount in order with its version, capabilities, screens, variables and status', async () => {
    const answer = await listWith([
      { name: 'environment', status: 'pass', detail: 'WORK_TOKEN set', variable: 'WORK_TOKEN' },
      {
        name: 'environment',
        status: 'skip',
        detail: 'TRACKER_URL not set',
        variable: 'TRACKER_URL',
      },
      {
        name: 'access',
        status: 'warn',
        detail: 'edgard answers on 10.0.0.5',
        fix: 'Keep it.',
        mount: 'work',
      },
      {
        name: 'access',
        status: 'fail',
        detail: 'admits everyone',
        fix: 'Set domains.',
        mount: 'work',
      },
      { name: 'access', status: 'fail', detail: 'not this one', mount: 'other' },
    ]);
    expect(
      'mounts' in answer
        ? { mounts: answer.mounts, count: answer.count, nextCursor: answer.nextCursor }
        : answer,
    ).toEqual({
      mounts: [
        {
          mountId: 'work',
          name: 'tracker',
          version: '2.1.0',
          capabilities: ['authentication', 'skills'],
          screens: [{ id: 'board', label: 'Board', icon: 'Task01Icon', role: 'viewer' }],
          variables: [
            { name: 'WORK_TOKEN', set: true },
            { name: 'TRACKER_URL', set: false },
          ],
          status: 'fail',
          detail: 'admits everyone',
          fix: 'Set domains.',
        },
        {
          mountId: 'plain',
          name: 'plain',
          version: '0.1.0',
          capabilities: [],
          screens: [],
          variables: [],
          status: 'pass',
        },
      ],
      count: 2,
      nextCursor: null,
    });
  });

  test('offers every built-in extension no mount uses, with its import, options, variables and hosts', async () => {
    const answer = await listWith([]);
    const { importFrom, exportName, definition } = builtInExtensions.github;
    const available = 'available' in answer ? answer.available : [];
    expect({
      names: available.map((entry) => entry.name),
      github: available.find((entry) => entry.name === 'github'),
    }).toEqual({
      names: builtInNames.map((name) => builtInExtensions[name].definition.name),
      github: {
        name: 'github',
        version: definition.version,
        importFrom,
        exportName,
        optionsRequired: !definition.options.safeParse(undefined).success,
        variables: Object.keys(definition.environment.shape).map((name) => ({ name })),
        hosts: [...(definition.hosts ?? [])],
      },
    });
  });

  test('leaves out a built-in a mount uses, and says a variable is set only when the doctor checked it', async () => {
    const github = defineExtension({
      name: 'github',
      version: '9.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({}),
    });
    const [linearName = '', slackName = ''] = [
      Object.keys(builtInExtensions.linear.definition.environment.shape)[0],
      Object.keys(builtInExtensions.slack.definition.environment.shape)[0],
    ];
    const extensions = createExtensions({
      mounts: [github(undefined, { id: 'code' })],
      runDoctor: async () => ({
        root: '/srv/edgar',
        ok: true,
        checks: [
          { name: 'environment', status: 'skip', detail: 'not set', variable: linearName },
          { name: 'environment', status: 'pass', detail: 'set', variable: slackName },
        ],
      }),
    });
    const answer = await extensions(
      { limit: 50 },
      await contextOf('vic@example.com', { default_role: 'viewer' }),
    );
    const available = answer.ok ? routes.extensions.output.parse(answer.value).available : [];
    const variable = (extension: string, name: string) =>
      available
        .find((entry) => entry.name === extension)
        ?.variables.find((entry) => entry.name === name);
    expect({
      github: available.some((entry) => entry.name === 'github'),
      linear: variable('linear', linearName),
      slack: variable('slack', slackName),
    }).toEqual({
      github: false,
      linear: { name: linearName, set: false },
      slack: { name: slackName, set: true },
    });
  });

  test('pages the mounts in mount order, the second page starting after the first and ending the list', async () => {
    const first = await listWith([], { limit: 1 });
    const cursor = 'nextCursor' in first && first.nextCursor !== null ? first.nextCursor : '';
    const second = await listWith([], { cursor, limit: 1 });
    const shape = (answer: typeof first) =>
      'mounts' in answer
        ? {
            ids: answer.mounts.map((mount) => mount.mountId),
            count: answer.count,
            more: answer.nextCursor !== null,
          }
        : answer;
    expect([shape(first), shape(second)]).toEqual([
      { ids: ['work'], count: 2, more: true },
      { ids: ['plain'], count: 2, more: false },
    ]);
  });

  test('warns on a mount with only a warning, and fails every mount when edgar.config.ts no longer loads', async () => {
    const warned = await listWith([
      { name: 'access', status: 'warn', detail: 'edgard answers on 10.0.0.5', mount: 'work' },
    ]);
    const broken = await listWith([
      { name: 'extensions', status: 'fail', detail: 'edgar.config.ts: bad', fix: 'Fix it.' },
    ]);
    const statuses = (answer: typeof warned) =>
      'mounts' in answer
        ? answer.mounts.map(({ status, detail, fix }) => ({ status, detail, fix }))
        : answer;
    expect([statuses(warned), statuses(broken)]).toEqual([
      [
        { status: 'warn', detail: 'edgard answers on 10.0.0.5', fix: undefined },
        { status: 'pass', detail: undefined, fix: undefined },
      ],
      [
        { status: 'fail', detail: 'edgar.config.ts: bad', fix: 'Fix it.' },
        { status: 'fail', detail: 'edgar.config.ts: bad', fix: 'Fix it.' },
      ],
    ]);
  });
});
