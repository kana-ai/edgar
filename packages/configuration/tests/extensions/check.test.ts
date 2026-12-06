import { defineConfig, defineExtension, type Tracker } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { checkMounts } from '../../src/extensions/check';

const demo = defineExtension({
  name: 'demo',
  version: '1.0.0',
  options: z.strictObject({ teams: z.array(z.string()).optional() }).default({}),
  environment: z.object({ DEMO_KEY: z.string().min(1) }),
});
const strict = defineExtension({
  name: 'strict',
  version: '1.0.0',
  options: z.strictObject({ size: z.number().max(1) }),
  environment: z.object({}),
});

describe('checkMounts', () => {
  test('accepts good mounts and lists their variable names', () => {
    const configuration = defineConfig({ extensions: [demo({ teams: ['A'] })] });
    const result = checkMounts(configuration.extensions, { DEMO_KEY: 'k' });
    expect(result.problems).toEqual([]);
    expect(result.extensions).toEqual([
      {
        mountId: 'demo',
        name: 'demo',
        version: '1.0.0',
        options: { teams: ['A'] },
        variables: ['DEMO_KEY'],
      },
    ]);
  });

  test('reports every problem at once, and never a variable value', () => {
    const canary = 'canary-value-123';
    const mounts = [
      demo(),
      demo(),
      { name: 'fake' },
      strict({ size: 5 }, { id: 'x' }),
      strict({ size: 0 }, { id: 'Bad Id' }),
    ];
    const result = checkMounts(mounts, { DEMO_KEY: '', OTHER: canary });
    expect(result.problems.map((problem) => problem.code)).toEqual([
      'error_variable_missing',
      'error_mount_duplicate',
      'error_variable_missing',
      'error_mount_plain',
      'error_mount_reserved',
      'error_invalid_value',
      'error_mount_id_invalid',
    ]);
    expect(JSON.stringify(result.problems)).not.toContain(canary);
  });

  test('refuses a declared capability that does not match its port, and accepts a missing one', () => {
    const tracker: Tracker = {
      keyPrefixes: async () => ({ ok: true, value: [] }),
      write: async () => ({ ok: true, value: { remoteId: 'one' } }),
      find: async () => ({ ok: true, value: 'absent' }),
    };
    const hollow = defineExtension({
      name: 'hollow',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({}),
      tracker: () => new Proxy<Tracker>(tracker, { get: () => undefined }),
    });
    const result = checkMounts([hollow(), demo()], { DEMO_KEY: 'k' });
    expect(result.problems.map((problem) => problem.code)).toEqual(['error_capability_invalid']);
  });
});

describe('checkMounts on variables', () => {
  const shaped = defineExtension({
    name: 'shaped',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z
      .object({
        SHAPED_URL: z.url('use a full URL such as https://example.com').optional(),
        SHAPED_A: z.string().optional(),
        SHAPED_B: z.string().optional(),
      })
      .refine((value) => (value.SHAPED_A === undefined) === (value.SHAPED_B === undefined), {
        error: 'set SHAPED_A and SHAPED_B together',
      }),
  });

  test('tells a missing variable, a malformed one and an incomplete set apart, never echoing a value', () => {
    const canary = 'not a url canary';
    const result = checkMounts([shaped(), demo()], {
      SHAPED_URL: canary,
      SHAPED_A: 'one',
      SHAPED_B: 'two',
    });
    expect(result.problems.map((problem) => problem.code)).toEqual([
      'error_variable_invalid',
      'error_variable_missing',
    ]);
    const incomplete = checkMounts([shaped()], { SHAPED_A: 'one' });
    expect(incomplete.problems.map((problem) => problem.code)).toEqual([
      'error_variables_incomplete',
    ]);
    expect(JSON.stringify(result.problems)).not.toContain(canary);
  });

  test('reads an optional variable set to an empty value as absent, and a required one as missing', () => {
    expect(checkMounts([shaped()], { SHAPED_URL: '' }).problems).toEqual([]);
    const result = checkMounts([demo()], { DEMO_KEY: '' });
    expect(result.problems.map((problem) => problem.code)).toEqual(['error_variable_missing']);
  });

  test('reads and reports a variable under the name the mount maps it to', () => {
    const mount = demo({}, { id: 'two', environment: { DEMO_KEY: 'TWO_KEY' } });
    const result = checkMounts([mount], { DEMO_KEY: 'k' });
    expect(result.problems.map((problem) => problem.code)).toEqual(['error_variable_missing']);
    expect(result.problems[0]?.message).toContain('TWO_KEY');
    expect(result.extensions[0]?.variables).toEqual(['TWO_KEY']);
    expect(checkMounts([mount], { TWO_KEY: 'k' }).problems).toEqual([]);
  });

  test('refuses a map naming a variable the extension lacks, or a name that is not upper snake case', () => {
    const unknown: Readonly<Record<string, string>> = { OTHER: 'ONE_KEY' };
    const mounts = [
      demo({}, { id: 'one', environment: unknown }),
      demo({}, { id: 'two', environment: { DEMO_KEY: 'two-key' } }),
    ];
    const result = checkMounts(mounts, { DEMO_KEY: 'k' });
    expect(result.problems.map((problem) => problem.code)).toEqual([
      'error_variable_map_invalid',
      'error_variable_map_invalid',
    ]);
  });
});
