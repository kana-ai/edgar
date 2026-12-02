import { protectedPaths } from '@edgar/core';
import type { z } from 'zod';
import type { Finding } from '../shared/state';

/** How much a person lets EDGAR fix on their pull request before it asks: every finding, all but blockers, nothing until asked, or nothing and no question. */
export type ReviewLevel = 'just_fix_it' | 'ask_blockers' | 'ask_everything' | 'review_only';

/** The level everyone is at until a person picks one. */
export const defaultLevel: ReviewLevel = 'just_fix_it';

/** What holds a finding back from a fix without a person at every level: the protected globs, read under the checkout's root. */
export interface Rails {
  readonly root: string;
  readonly protected: readonly string[];
}

/** Which findings a review fixes at once and which it asks a person about. */
export interface ReviewPlan {
  readonly fix: readonly string[];
  readonly ask: readonly string[];
}

/**
 * Tells whether a level asks a person before it fixes a finding the rails let through.
 * @param level The level.
 * @param finding The finding.
 * @returns True when the level asks first.
 */
function asksFirst(level: ReviewLevel, finding: z.infer<typeof Finding>): boolean {
  switch (level) {
    case 'just_fix_it':
    case 'review_only':
      return false;
    case 'ask_blockers':
      return finding.severity === 'blocker';
    case 'ask_everything':
      return true;
    default:
      level satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Splits a review's upheld findings into those it fixes at once and those it asks about: a finding on a protected path is always asked about and never fixed without a person, the level asks about the ones it names, and review only fixes and asks nothing.
 * @param findings The upheld findings, numbered.
 * @param level The level of the pull request's author.
 * @param rails What holds a finding back at every level.
 * @returns The ids to fix and to ask about, in the review's order.
 */
export function planOf(
  findings: readonly z.infer<typeof Finding>[],
  level: ReviewLevel,
  rails: Rails,
): ReviewPlan {
  const held = (finding: z.infer<typeof Finding>) =>
    protectedPaths(rails.root, rails.protected, [finding.path]).length > 0;
  const asked = findings.filter(
    (finding) => level !== 'review_only' && (held(finding) || asksFirst(level, finding)),
  );
  const fixed = findings.filter((finding) => level !== 'review_only' && !asked.includes(finding));
  return { fix: fixed.map((finding) => finding.id), ask: asked.map((finding) => finding.id) };
}
