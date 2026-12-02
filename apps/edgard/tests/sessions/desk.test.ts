import { defineExtension, ok, secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { deskOf, deskSecrets, unofferedTools } from '../../src/sessions/desk';

describe('unofferedTools', () => {
  const agents = [
    { frontmatter: { name: 'planner', tools: ['fs.read', 'vendor__look'] } },
    { frontmatter: { name: 'reader', tools: ['vendor__look', 'gone__look'] } },
  ] as const;
  const modes = { feeder_team: ['fs.read', 'lost__look'], reviewer: ['vendor__look'] } as const;

  test('stops the start on each agent and mode that names a tool no mount offers', () => {
    const found = unofferedTools(agents, modes, [{ name: 'vendor__look' }]);
    expect(found.map((entry) => entry.code)).toEqual([
      'error_session_tool_unmounted',
      'error_session_tool_unmounted',
    ]);
    expect(found[0]?.message).toMatch(/agent reader .* gone__look/);
    expect(found[1]?.message).toMatch(/mode feeder_team .* lost__look/);
  });

  test("lets a workspace start that names EDGAR's own tools and offered ones", () => {
    const offered = ['vendor__look', 'gone__look', 'lost__look'].map((name) => ({ name }));
    expect(unofferedTools(agents, modes, offered)).toEqual([]);
  });
});

describe('deskSecrets', () => {
  const vendor = defineExtension({
    name: 'vendor',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({
      VENDOR_LOGIN: secret,
      VENDOR_SITE: z.string().min(1),
      VENDOR_EXTRA: secret.optional(),
    }),
  });
  const environment = {
    SECOND_LOGIN: 'second-vendor-credential',
    VENDOR_LOGIN: 'vendor-credential',
    VENDOR_SITE: 'site.example.com',
  };

  test('adds the variables a mount declares as secrets to the held values, under the names it maps', () => {
    const mounts = [
      vendor(),
      vendor({}, { id: 'two', environment: { VENDOR_LOGIN: 'SECOND_LOGIN' } }),
    ];
    expect(deskSecrets(['held-credential', 'vendor-credential'], mounts, environment)).toEqual([
      'held-credential',
      'vendor-credential',
      'second-vendor-credential',
    ]);
  });

  test('leaves out a value so short that it would refuse ordinary text', () => {
    expect(deskSecrets(['on', '1234567', '12345678'], [], environment)).toEqual(['12345678']);
  });
});

describe('deskOf', () => {
  test("admits each of the session's tokens, one added later too, and no other key", () => {
    const tokens = ['main-session-token'];
    const desk = deskOf({
      offered: [
        {
          name: 'vendor__look',
          description: 'Looks one thing up.',
          input: z.strictObject({}),
          inputSchema: {},
          run: async () => ok('found'),
        },
      ],
      held: ['vendor__look'],
      tokens,
      redact: (value) => value,
      logger: { log: () => {} },
      sessionId: 'one',
    });
    tokens.push('spare-session-token');
    const keys = ['main-session-token', 'spare-session-token', '', 'main-session', 'other-token'];
    expect(keys.map((key) => desk?.admits(key))).toEqual([true, true, false, false, false]);
  });
});
