import { protectedPaths, type ReviewLevel } from '@edgar/core';
import type { z } from 'zod';
import { segments } from '../card/review';
import type { Finding } from '../shared/state';

/** What holds a finding back from a fix without a person at every level: the protected globs, read under the checkout's root, and the files the pull request changes, since nothing outside them is pushed to the author's branch. */
export interface Rails {
  readonly root: string;
  readonly protected: readonly string[];
  readonly changed: ReadonlySet<string>;
}

/** Which findings a review fixes at once, which it asks a person about, which lie in files the pull request does not change, and which lie on a protected path the level does not ask about; the last two are reported to its author as found and not fixed. */
export interface ReviewPlan {
  readonly fix: readonly string[];
  readonly ask: readonly string[];
  readonly outside: readonly string[];
  readonly guarded: readonly string[];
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
 * Splits a review's upheld findings into those it fixes at once and those it asks about: a finding in a file the pull request does not change, both paths written one way, is neither; the level asks about the ones it names, since its author chose to be asked; a finding on a protected path it does not ask about is never fixed and never asked about, only reported; and review only fixes and asks nothing.
 * @param findings The upheld findings, numbered.
 * @param level The level of the pull request's author.
 * @param rails What holds a finding back at every level.
 * @returns The ids to fix, to ask about and outside the pull request's files, in the review's order.
 */
export function planOf(
  findings: readonly z.infer<typeof Finding>[],
  level: ReviewLevel,
  rails: Rails,
): ReviewPlan {
  const held = (finding: z.infer<typeof Finding>) =>
    protectedPaths(rails.root, rails.protected, [finding.path]).length > 0;
  const changed = new Set([...rails.changed].map(segments));
  const inside = findings.filter((finding) => changed.has(segments(finding.path)));
  const asked = inside.filter((finding) => level !== 'review_only' && asksFirst(level, finding));
  const guarded = inside.filter((finding) => held(finding) && !asked.includes(finding));
  const fixed = inside.filter(
    (finding) => level !== 'review_only' && !asked.includes(finding) && !guarded.includes(finding),
  );
  const ids = (list: readonly z.infer<typeof Finding>[]) => list.map((finding) => finding.id);
  const outside = findings.filter((finding) => !inside.includes(finding));
  return { fix: ids(fixed), ask: ids(asked), outside: ids(outside), guarded: ids(guarded) };
}
