import { describe, expect, test } from 'bun:test';
import { planReply } from '../../src/card/parts';
import { freeze, parsePlan, verifyFrozen, type Plan } from '../../src/card/plan';
import { world } from '../shared/world';

const plan: Plan = {
  title: 'Stop the button from submitting twice',
  type: 'bug-fix',
  paths: ['src/button.ts', 'tests/button.test.ts'],
  tests: ['the button submits once'],
  risk: 'low',
  riskReason: "Only the button's click handler changes.",
  summary: 'Stop the button from submitting twice.',
};

describe('parsePlan', () => {
  test('keeps the title, type, expected paths, tests to add, risk with its reason, and summary', () => {
    expect(parsePlan(plan)).toEqual({ ok: true, value: plan });
  });

  test('keeps whether the change breaks existing use and what a user does to move to it', () => {
    const breaking = { ...plan, breaking: true, migration: 'Rename the submit option to send.' };
    expect(parsePlan(breaking)).toEqual({ ok: true, value: breaking });
  });

  test.each([
    ['an empty migration', { ...plan, migration: '' }, 'migration'],
    ['an absolute path', { ...plan, paths: ['/srv/app.ts'] }, 'paths.0'],
    ['a parent segment', { ...plan, paths: ['src/../../x'] }, 'paths.0'],
    ['a path under .git', { ...plan, paths: ['.git/config'] }, 'paths.0'],
    ['an unknown risk', { ...plan, risk: 'none' }, 'risk'],
    ['an unknown key', { ...plan, extra: true }, 'the top level'],
    ['no paths', { ...plan, paths: [] }, 'paths'],
    ['an unknown type', { ...plan, type: 'feature' }, 'type'],
    ['an empty title', { ...plan, title: '' }, 'title'],
    ['an empty risk reason', { ...plan, riskReason: '' }, 'riskReason'],
  ])('refuses %s', (_name, value, where) => {
    const parsed = parsePlan(value);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.map((entry) => entry.code)).toEqual(['error_plan_invalid']);
    expect(parsed.error[0]?.message).toContain(where);
  });
});

describe('freeze', () => {
  const input = { title: 'Fix the button', labels: ['bug'], number: 12 };
  const configuration = { checks: [{ name: 'test', run: 'bun test' }], base: 'main' };

  test('the digest is a sha256 over canonical JSON, whatever the key order', () => {
    const frozen = freeze(input, configuration);
    expect(frozen.digest).toMatch(/^[0-9a-f]{64}$/);
    const reordered = freeze(
      { number: 12, labels: ['bug'], title: 'Fix the button' },
      { base: 'main', checks: [{ run: 'bun test', name: 'test' }] },
    );
    expect(reordered.digest).toBe(frozen.digest);
    expect(freeze(input, { ...configuration, base: 'next' }).digest).not.toBe(frozen.digest);
  });

  test('the frozen value is a copy the caller cannot change afterwards', () => {
    const labels = ['bug'];
    const frozen = freeze({ labels }, {});
    labels.push('later');
    expect(frozen.input).toEqual({ labels: ['bug'] });
  });

  test('a number JSON cannot hold is a bug', () => {
    expect(() => freeze({ size: Number.NaN }, {})).toThrow(RangeError);
  });
});

describe('verifyFrozen', () => {
  const frozen = freeze({ title: 'Fix' }, { base: 'main' });

  test('goes on when the input and configuration are unchanged', () => {
    expect(
      verifyFrozen(frozen, { input: { title: 'Fix' }, configuration: { base: 'main' } }),
    ).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test.each([
    ['the input', { input: { title: 'Fix it' }, configuration: { base: 'main' } }],
    ['the configuration', { input: { title: 'Fix' }, configuration: { base: 'next' } }],
  ])('refuses to go on when %s drifted', (_name, current) => {
    const verified = verifyFrozen(frozen, current);
    expect(verified.ok).toBe(false);
    if (!verified.ok) expect(verified.error.code).toBe('error_plan_drifted');
  });
});

describe("the planner's wait", () => {
  test('a wait reads with an ISO time to wait until, and never without one', () => {
    const reply = planReply(world().project);
    const wait = { wait: 'The fixed release is not a day old yet.', until: '2026-01-03T04:00:00Z' };
    expect(reply.safeParse(wait).success).toBe(true);
    expect(reply.safeParse({ wait: wait.wait }).success).toBe(false);
    expect(reply.safeParse({ ...wait, until: 'tomorrow' }).success).toBe(false);
  });
});
