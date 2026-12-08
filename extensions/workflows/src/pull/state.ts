import { z } from 'zod';
import {
  commitId,
  Finding,
  Proved,
  Reviewable,
  Reviewed,
  RunInput,
  upheldLimit,
} from '../shared/state';

/** The pull request pr.review works on: its number, link, branch, the newest head the run checked out, which a fix is pushed onto, the sha256 of each protected path it changes as the checkout held it, null for a deleted one, and every path that head changes against the base the checkout merged, which the first push sends too, none for a state stored before it was kept. */
export const ReviewedPull = z.strictObject({
  number: z.int().min(1),
  url: z.string(),
  branch: z.string().min(1),
  head: commitId,
  written: z.record(z.string(), z.string().nullable()),
  changed: z.array(z.string().min(1)).default([]),
});

/** After the checkout of the pull request's head with its base merged in: card.to-pr's state before its checks, with the pull request. */
export const Opened = Proved.extend({ pull: ReviewedPull });

/** A pull request the run cannot review, with its number and why. */
export const Unreviewable = z.strictObject({
  input: RunInput,
  number: z.int().min(1),
  reason: z.string().min(1),
});

/** How many exchanges a review's discussion holds before the run ends: replies a person discussed in, and answers it could not take, together. */
export const exchangeLimit = 10;

/** How many times a run catches up with a branch someone else pushed to, before it gives up the fix. */
export const catchUpLimit = 3;

/** The most times a review waits for the run that opened the pull request to settle before it pushes: twelve waits of five minutes, an hour. */
export const writerWaitLimit = 12;

/** How long a review waits for the run that opened the pull request before it tries the claim again. */
export const writerWaitSeconds = 300;

/** A finding as the review posted it, under the id the review gives it, such as F1, with the forge id of its note when it went on lines, absent for one in the review's text. */
const PostedFinding = Finding.extend({ note: z.string().min(1).max(100).exactOptional() });

/** A suggestion the reviewer changed in a discussion, not yet posted in its note's thread: the finding's id, the new text of its lines and why. */
const Revision = z.strictObject({
  id: z.string().min(1).max(100),
  suggestion: z.string().max(20_000),
  why: z.string().min(1).max(1000),
});

/** One turn of a review's discussion: the person's words, or Edgar's reply. */
const Turn = z.strictObject({
  from: z.enum(['person', 'edgar']),
  text: z.string().min(1).max(4000),
});

/** A finding a fix round applied: its id and the commit that applied it, absent when the fixer found nothing to change for it. */
const Landed = z.strictObject({
  id: z.string().min(1).max(100),
  commit: commitId.exactOptional(),
});

/** The review Edgar posts and what came of it: its id and link, absent until it is posted, its findings, the exchanges so far with the discussion's turns, the revised suggestions still to post, when the pull request's comments were last read for an answer no question waited for, the findings the author applied by a reply under their notes until that read joins them with the author's other answers, and, once the author chose, the ids this round applies with their words and whether the branch moved before the fix or the push; across rounds, the findings applied so far, the newest commit Edgar pushed onto the head it checked out, which the next round goes onto and the moved check compares with, absent again once the run caught up with a newer head, and the tree's fingerprint that push left; why the last answer was refused, which the next question starts with; the findings the author left open, which no question asks about again; the findings the review asks a person about rather than fixing at once, absent on a review that asked about every finding before it fixed any; why a fix made before the review was posted was not pushed; whether the question closed with no answer; once the run caught up with a branch someone else pushed to, the head the review read and how many times it caught up; and how many times it waited for the run that opened the pull request to settle before its push. The findings on a protected path its author's level does not ask about, left as found and said so, are kept apart. */
const Discussion = z.strictObject({
  id: z.string().min(1).max(100).exactOptional(),
  url: z.string().max(2048).exactOptional(),
  findings: z.array(PostedFinding).max(upheldLimit),
  exchanges: z.int().min(0).max(exchangeLimit),
  turns: z.array(Turn).max(exchangeLimit * 2),
  revised: z.array(Revision).max(upheldLimit),
  read: z.iso.datetime().exactOptional(),
  applied: z.array(z.string().min(1).max(100)).max(upheldLimit).exactOptional(),
  chosen: z.array(z.string().min(1).max(100)).max(upheldLimit).exactOptional(),
  text: z.string().min(1).max(4000).exactOptional(),
  moved: z.boolean().exactOptional(),
  pushed: commitId.exactOptional(),
  held: z.array(z.string().min(1)).exactOptional(),
  done: z.array(Landed).max(upheldLimit).exactOptional(),
  tree: z.string().min(1).max(200).exactOptional(),
  said: z.string().min(1).max(1000).exactOptional(),
  left: z.array(z.string().min(1).max(100)).max(upheldLimit).exactOptional(),
  asks: z.array(z.string().min(1).max(100)).max(upheldLimit).exactOptional(),
  guarded: z.array(z.string().min(1).max(100)).max(upheldLimit).exactOptional(),
  stopped: z.string().min(1).max(1000).exactOptional(),
  lapsed: z.literal(true).exactOptional(),
  reviewed: commitId.exactOptional(),
  catchUps: z.int().min(1).max(catchUpLimit).exactOptional(),
  waits: z.int().min(1).max(writerWaitLimit).exactOptional(),
});

/** After the review was posted on the pull request: the reviewed state with the pull request, the change's diff the discussion reads, the review, and the commit its evidence was taken again at after its push, until the pull request shows that evidence. */
export const Posted = Reviewed.extend({
  pull: ReviewedPull,
  diff: Reviewable.shape.diff,
  review: Discussion,
  retook: commitId.exactOptional(),
});
/** After the review was posted on the pull request. */
export type Posted = z.infer<typeof Posted>;
