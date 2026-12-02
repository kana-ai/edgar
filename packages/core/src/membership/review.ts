/** How much EDGAR may do on a pull request a person wrote before it asks them: fix every finding, fix all but blockers, fix nothing until asked, or review and push nothing. */
export type ReviewLevel = 'just_fix_it' | 'ask_blockers' | 'ask_everything' | 'review_only';

/** Every review level, in the order Settings lists them. */
export const reviewLevels: readonly ReviewLevel[] = [
  'just_fix_it',
  'ask_blockers',
  'ask_everything',
  'review_only',
];

/** The level a person is at until they pick one. */
export const defaultReviewLevel: ReviewLevel = 'just_fix_it';
