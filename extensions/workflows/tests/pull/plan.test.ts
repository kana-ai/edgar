import type { ReviewLevel } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import { planOf, type ReviewPlan } from '../../src/pull/plan';
import type { Finding } from '../../src/shared/state';

/** A review's findings: a blocker, a suggestion, and a major one on a protected path. */
const findings: readonly z.infer<typeof Finding>[] = [
  { id: 'F1', path: 'src/form.ts', severity: 'blocker', summary: 'Drops the data.' },
  { id: 'F2', path: 'src/button.ts', severity: 'suggestion', summary: 'Rename it.' },
  { id: 'F3', path: '.github/workflows/ci.yml', summary: 'Runs on every branch.' },
];

/** The rails of a checkout that protects the forge's own configuration, on a pull request that changes every finding's file. */
const rails = {
  root: '/slots/run',
  protected: ['.github/**'],
  changed: new Set(findings.map((finding) => finding.path)),
};

/** Each level with the plan it makes of the findings. */
const plans: readonly (readonly [ReviewLevel, ReviewPlan])[] = [
  ['just_fix_it', { fix: ['F1', 'F2'], ask: [], outside: [], guarded: ['F3'] }],
  ['ask_blockers', { fix: ['F2'], ask: ['F1'], outside: [], guarded: ['F3'] }],
  ['ask_everything', { fix: [], ask: ['F1', 'F2', 'F3'], outside: [], guarded: [] }],
  ['review_only', { fix: [], ask: [], outside: [], guarded: ['F3'] }],
];

describe('planOf', () => {
  test.each(plans)(
    '%s fixes and asks what its level says, never fixing a protected path, and asks about one only when its level asks',
    (level, plan) => {
      expect(planOf(findings, level, rails)).toEqual(plan);
    },
  );

  test.each(plans.map(([level]) => level))(
    '%s neither fixes nor asks about a finding in a file the pull request does not change',
    (level) => {
      const changed = new Set(['src/form.ts', '.github/workflows/ci.yml']);
      const plan = planOf(findings, level, { ...rails, changed });
      expect(plan.outside).toEqual(['F2']);
      expect([...plan.fix, ...plan.ask]).not.toContain('F2');
    },
  );

  test('fixes a finding whose path is written another way than the changed file it names', () => {
    const dotted = findings.map((finding) => ({ ...finding, path: `./${finding.path}` }));
    const changed = new Set(['src//form.ts', 'src/button.ts', '.github/workflows/ci.yml']);
    expect(planOf(dotted, 'just_fix_it', { ...rails, changed })).toEqual({
      fix: ['F1', 'F2'],
      ask: [],
      outside: [],
      guarded: ['F3'],
    });
  });
});
