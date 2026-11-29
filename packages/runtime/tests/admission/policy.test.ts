import { describe, expect, test } from 'bun:test';
import {
  decide,
  denyingRule,
  deriveChild,
  stricter,
  type Effect,
  type PermissionPolicy,
  type Rule,
} from '../../src/admission/policy';

const policy: PermissionPolicy = {
  version: 1,
  rules: [
    { effect: 'allow', tool: 'shell', args: ['git'] },
    { effect: 'ask', tool: 'shell', args: ['git', 'push'] },
    { effect: 'deny', tool: 'shell', args: ['git', '--force'] },
    { effect: 'allow', tool: 'fs.read' },
  ],
};

const tools = ['shell', 'fs.read', 'fs.edit'] as const;
const words = ['git', 'push', 'status', '--force', 'rm', '-r'] as const;
const effects = ['allow', 'ask', 'deny'] as const;

/**
 * Builds a seeded pseudo-random source, so a failing case can be replayed.
 * @param seed The seed.
 * @returns A function giving numbers in [0, 1).
 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Picks one item of a list.
 * @param next The random source.
 * @param items The list.
 * @returns One item.
 */
function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)] ?? items[0] ?? pick(next, items);
}

/**
 * Draws a few words.
 * @param next The random source.
 * @returns Up to three words.
 */
function draw(next: () => number): readonly string[] {
  return Array.from({ length: Math.floor(next() * 4) }, () => pick(next, words));
}

/**
 * Draws a random rule.
 * @param next The random source.
 * @returns The rule.
 */
function rule(next: () => number): Rule {
  return { effect: pick(next, effects), tool: pick(next, tools), args: draw(next) };
}

const rank = { allow: 0, ask: 1, deny: 2 } as const satisfies Record<Effect, number>;

describe('decide', () => {
  test.each([
    [['git', 'status'], 'allow'],
    [['git', 'push', 'origin'], 'ask'],
    [['git', 'push', '--force'], 'deny'],
    [['rm', '-r'], 'deny'],
  ] as const)('deny beats ask beats allow: shell %p is %s', (args, effect) => {
    expect(decide(policy, { tool: 'shell', args })).toBe(effect);
  });

  test('denies a call no allow covers, an unknown tool and an ask alone included', () => {
    const askOnly: PermissionPolicy = { version: 1, rules: [{ effect: 'ask', tool: 'shell' }] };
    expect(decide(policy, { tool: 'web.fetch', args: [] })).toBe('deny');
    expect(decide({ version: 1, rules: [] }, { tool: 'fs.read', args: [] })).toBe('deny');
    expect(decide(askOnly, { tool: 'shell', args: ['ls'] })).toBe('deny');
  });

  test('an allow covers only calls that start with its words', () => {
    const narrow: PermissionPolicy = {
      version: 1,
      rules: [{ effect: 'allow', tool: 'shell', args: ['git', 'status'] }],
    };
    expect(decide(narrow, { tool: 'shell', args: ['git', 'push', 'status'] })).toBe('deny');
  });

  test('picks the stricter effect', () => {
    expect([stricter('allow', 'ask'), stricter('deny', 'ask'), stricter('allow', 'allow')]).toEqual(
      ['ask', 'deny', 'allow'],
    );
  });
});

describe('a deny narrowed to paths', () => {
  const paths = { root: '/work/slot', globs: ['certs/**'] };
  const guarded: PermissionPolicy = {
    version: 1,
    rules: [
      { effect: 'allow', tool: 'fs.edit' },
      { effect: 'allow', tool: 'shell' },
      { effect: 'deny', tool: 'fs.edit', paths },
      { effect: 'deny', tool: 'shell', args: ['cp'], paths },
    ],
  };

  test.each([
    ['fs.edit', ['certs/key.pem'], 'deny'],
    ['fs.edit', ['/work/slot/certs/ca/root.pem'], 'deny'],
    ['fs.edit', ['src/a.ts'], 'allow'],
    ['fs.edit', [], 'allow'],
    ['shell', ['cp', 'new.pem', 'certs/key.pem'], 'deny'],
    ['shell', ['cp', 'certs/key.pem'], 'deny'],
    ['shell', ['cat', 'certs/key.pem'], 'allow'],
    ['shell', ['cp', 'a.ts', 'b.ts'], 'allow'],
  ] as const)('%s %p is %s', (tool, args, effect) => {
    expect(decide(guarded, { tool, args })).toBe(effect);
  });
});

describe('denyingRule', () => {
  test('names the deny rule that covers a call, and none for a call only missing an allow', () => {
    expect(denyingRule(policy, { tool: 'shell', args: ['git', 'push', '--force'] })).toEqual({
      effect: 'deny',
      tool: 'shell',
      args: ['git', '--force'],
    });
    expect(denyingRule(policy, { tool: 'shell', args: ['rm', '-r'] })).toBeUndefined();
  });
});

describe('deriveChild', () => {
  test('keeps every parent deny and ask and only the delegated allows the parent holds', () => {
    const child = deriveChild(policy, [
      { effect: 'allow', tool: 'shell', args: ['git', 'push'] },
      { effect: 'allow', tool: 'shell', args: ['rm'] },
      { effect: 'allow', tool: 'fs.read' },
    ]);
    expect(child.rules).toEqual([
      { effect: 'ask', tool: 'shell', args: ['git', 'push'] },
      { effect: 'deny', tool: 'shell', args: ['git', '--force'] },
      { effect: 'allow', tool: 'shell', args: ['git', 'push'] },
      { effect: 'allow', tool: 'fs.read' },
    ]);
  });

  test('a child is never looser than its parent, over random rule sets', () => {
    const next = random(20_261_128);
    const looser = Array.from({ length: 2_000 }, () => {
      const parent: PermissionPolicy = {
        version: 1,
        rules: Array.from({ length: 5 }, () => rule(next)),
      };
      const child = deriveChild(
        parent,
        Array.from({ length: 5 }, () => rule(next)),
      );
      const call = { tool: pick(next, tools), args: draw(next) };
      return {
        parent,
        child,
        call,
        parentEffect: decide(parent, call),
        childEffect: decide(child, call),
      };
    }).filter((sample) => rank[sample.childEffect] < rank[sample.parentEffect]);
    expect(looser).toEqual([]);
  });
});
