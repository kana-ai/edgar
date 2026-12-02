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

/** The rails of a checkout that protects the forge's own configuration. */
const rails = { root: '/slots/run', protected: ['.github/**'] };

/** Each level with the plan it makes of the findings. */
const plans: readonly (readonly [ReviewLevel, ReviewPlan])[] = [
  ['just_fix_it', { fix: ['F1', 'F2'], ask: ['F3'] }],
  ['ask_blockers', { fix: ['F2'], ask: ['F1', 'F3'] }],
  ['ask_everything', { fix: [], ask: ['F1', 'F2', 'F3'] }],
  ['review_only', { fix: [], ask: [] }],
];

describe('planOf', () => {
  test.each(plans)(
    '%s fixes and asks what its level says, never fixing a protected path',
    (level, plan) => {
      expect(planOf(findings, level, rails)).toEqual(plan);
    },
  );
});
