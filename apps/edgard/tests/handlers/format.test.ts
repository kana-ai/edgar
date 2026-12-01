import { defineExtension } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { named, titlesOf } from '../../src/handlers/format';

const base = { version: '1.0.0', options: z.strictObject({}), environment: z.object({}) };
const logs = defineExtension({ ...base, name: 'logs', title: 'Log Feed' });
const bare = defineExtension({ ...base, name: 'bare' });

describe('titlesOf', () => {
  test('keeps the title each mounted extension declares, by its name, and leaves out one that declares none', () => {
    expect([...titlesOf([logs({}), logs({}, { id: 'second' }), bare({})])]).toEqual([
      ['logs', 'Log Feed'],
    ]);
  });
});

describe('named', () => {
  test('names the source and the origin a title is known for, and adds nothing for the others', () => {
    const titles = titlesOf([logs({})]);
    expect(named({ source: 'logs' }, titles)).toEqual({ source: 'logs', sourceName: 'Log Feed' });
    expect(named({ source: 'retry', origin: 'logs' }, titles)).toEqual({
      source: 'retry',
      origin: 'logs',
      originName: 'Log Feed',
    });
    expect(named({ source: 'bare' }, titles)).toEqual({ source: 'bare' });
  });
});
