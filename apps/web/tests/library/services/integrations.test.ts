import type { OutputOf } from '@edgar/contracts';
import type { AddChoice } from '@edgar/ui/screens';
import { describe, expect, test } from 'bun:test';
import {
  addCheckOf,
  choicesOf,
  commandOf,
  integrationsOf,
  openedFeeder,
} from '#web/library/services/integrations';

const extensions: OutputOf<'extensions'> = {
  mounts: [
    {
      mountId: 'work',
      name: 'linear',
      version: '2.1.0',
      capabilities: ['tracker', 'feeder'],
      screens: [{ id: 'board', label: 'Board', icon: 'Task01Icon', role: 'viewer' }],
      variables: [{ name: 'LINEAR_API_KEY', set: true }],
      status: 'pass',
    },
    {
      mountId: 'codex',
      name: 'codex',
      version: '1.0.0',
      capabilities: ['runtime'],
      screens: [],
      variables: [
        { name: 'OPENAI_API_KEY', set: false },
        { name: 'OPENAI_BASE_URL', set: true },
      ],
      status: 'fail',
      detail: 'edgar.config.ts no longer loads.',
      fix: 'Run `edgar doctor` and fix what it names.',
    },
    {
      mountId: 'sign-in',
      name: 'google-iap',
      version: '0.3.0',
      capabilities: ['authentication'],
      screens: [],
      variables: [],
      status: 'warn',
      detail: 'EDGAR_HOST is 10.0.0.5.',
    },
  ],
  available: [
    {
      name: 'github',
      version: '1.4.0',
      importFrom: '@edgar/extension-github',
      exportName: 'github',
      optionsRequired: true,
      variables: [{ name: 'GITHUB_TOKEN' }],
      hosts: ['api.github.com'],
    },
  ],
  count: 3,
  nextCursor: null,
};

const configuration = [
  "import { defineConfig } from '@edgar/core';",
  '',
  'export default defineConfig({',
  '  extensions: [',
  '  ],',
  '});',
].join('\n');
describe('integrationsOf', () => {
  test('gives each row its own health, a sign-in group, and the fix command as its action', () => {
    expect(integrationsOf(extensions).extensions).toEqual([
      {
        id: 'work',
        name: 'linear · work',
        sub: 'tracker, feeder',
        logo: 'linear',
        kind: 'tracker',
        health: { kind: 'healthy' },
        lastSignal: 'Version 2.1.0',
        end: { kind: 'none' },
      },
      {
        id: 'codex',
        name: 'codex',
        sub: 'runtime',
        logo: 'openai',
        kind: 'modelKey',
        health: {
          kind: 'problem',
          tone: 'bad',
          label: 'Check failed',
          icon: 'alert',
          attention: true,
        },
        lastSignal: 'Version 1.0.0',
        end: { kind: 'fix', id: 'copy edgar doctor', label: 'Copy the fix', primary: false },
      },
      {
        id: 'sign-in',
        name: 'google-iap · sign-in',
        sub: 'authentication',
        logo: 'inbox',
        kind: 'signIn',
        health: {
          kind: 'problem',
          tone: 'wait',
          label: 'Needs a look',
          icon: 'alert',
          attention: false,
        },
        lastSignal: 'Version 0.3.0',
        end: { kind: 'none' },
      },
    ]);
  });

  test('puts a notifier with the channels and a secret store under Other, never with the channels', () => {
    const mount = extensions.mounts[0];
    if (mount === undefined) throw new Error('the fixture has a first mount');
    const rows = integrationsOf({
      mounts: [
        { ...mount, mountId: 'email', name: 'email', capabilities: ['notifier'] },
        { ...mount, mountId: 'vault', name: 'vault', capabilities: ['secrets'] },
      ],
    }).extensions;
    expect(rows.map((row) => [row.name, row.kind])).toEqual([
      ['email', 'channel'],
      ['vault', 'other'],
    ]);
  });

  test('fills a panel with only its own mount: facts, health, fix and its variables', () => {
    const data = integrationsOf(extensions);
    expect(data.details['codex']).toEqual({
      health: {
        kind: 'problem',
        tone: 'bad',
        label: 'Check failed',
        icon: 'alert',
        attention: true,
      },
      properties: [
        { label: 'Package', value: 'codex' },
        { label: 'Version', value: '1.0.0', mono: true },
        { label: 'Mount id', value: 'codex', mono: true },
        { label: 'Provides', value: 'runtime' },
      ],
      command: 'edgar doctor',
      checks: [
        {
          name: 'edgar.config.ts no longer loads.',
          state: 'bad',
          output: { error: 'Run `edgar doctor` and fix what it names.' },
        },
        { name: 'OPENAI_API_KEY is not set', state: 'skip' },
        { name: 'OPENAI_BASE_URL is set', state: 'ok' },
      ],
      notes: ['What to do: Run `edgar doctor` and fix what it names.'],
      aside: 'Variables appear by name only. Their values never leave the server.',
      actions: [{ id: 'copy edgar doctor', label: 'Copy edgar doctor', primary: true }],
    });
    expect(JSON.stringify(data.details['codex'])).not.toMatch(
      /LINEAR_API_KEY|EDGAR_HOST|EDGAR_SOCKET/,
    );
    expect(data.details['work']?.checks).toEqual([{ name: 'LINEAR_API_KEY is set', state: 'ok' }]);
  });
});

describe('openedFeeder', () => {
  test('gives a mount that feeds an Open feeder action that names it, and no other mount one', () => {
    const { details } = integrationsOf(extensions);
    const opened = Object.entries(details).flatMap(([id, detail]) =>
      (detail.actions ?? []).flatMap((action) => {
        const mount = openedFeeder(action.id);
        return mount === undefined ? [] : [[id, mount, action.label, action.primary]];
      }),
    );
    expect(opened).toEqual([['work', 'work', 'Open feeder', true]]);
    expect(openedFeeder('copy edgar doctor')).toBeUndefined();
  });
});

describe('commandOf', () => {
  test('finds the command a fix marks in backticks, and none otherwise', () => {
    expect([
      commandOf('Run `edgar init <folder>` to create a workspace.'),
      commandOf('Set it in the workspace .env.'),
      commandOf(undefined),
    ]).toEqual(['edgar init <folder>', undefined, undefined]);
  });
});

describe('choicesOf', () => {
  test('offers each built-in with its import, call, variables and the change against edgar.config.ts', () => {
    expect(choicesOf(extensions.available, configuration)).toEqual([
      {
        id: 'github',
        package: '@edgar/extension-github 1.4.0',
        importLine: "import { github } from '@edgar/extension-github';",
        call: 'github()',
        optionsRequired: true,
        diff: {
          added: 2,
          lines: [
            { kind: 'context', number: 1, text: "import { defineConfig } from '@edgar/core';" },
            { kind: 'add', number: 2, text: "import { github } from '@edgar/extension-github';" },
            { kind: 'context', number: 3, text: '' },
            { kind: 'context', number: 5, text: '  extensions: [' },
            { kind: 'add', number: 6, text: '    github(),' },
            { kind: 'context', number: 7, text: '  ],' },
          ],
        },
        variables: [{ name: 'GITHUB_TOKEN' }],
        hosts: ['api.github.com'],
      },
    ]);
  });

  test('leaves the change out when the file is unknown or has no extensions list', () => {
    expect([
      choicesOf(extensions.available, undefined)[0]?.diff,
      choicesOf(extensions.available, 'export default {};')[0]?.diff,
    ]).toEqual([undefined, undefined]);
  });
});

describe('addCheckOf', () => {
  const picked: AddChoice = {
    id: 'github',
    package: '@edgar/extension-github 1.4.0',
    importLine: "import { github } from '@edgar/extension-github';",
    call: 'github()',
    optionsRequired: true,
    variables: [],
    hosts: [],
  };

  test('says checking while the doctor runs, and missing while the extension is still offered', () => {
    const data = integrationsOf(extensions);
    expect([
      addCheckOf(picked, [picked], data, true),
      addCheckOf(picked, [picked], data, false),
    ]).toEqual([{ kind: 'checking' }, { kind: 'missing' }]);
  });

  test('says mounted with the doctor lines of its mount once it is no longer offered', () => {
    const data = integrationsOf({
      mounts: [
        {
          mountId: 'code',
          name: 'github',
          version: '1.4.0',
          capabilities: ['forge'],
          screens: [],
          variables: [{ name: 'GITHUB_TOKEN', set: false }],
          status: 'pass',
        },
      ],
    });
    expect(addCheckOf(picked, [], data, false)).toEqual({
      kind: 'mounted',
      checks: [
        { name: 'github is mounted', state: 'ok' },
        { name: 'GITHUB_TOKEN is not set', state: 'skip' },
      ],
    });
  });
});
