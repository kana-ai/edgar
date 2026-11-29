import type { OwedWrite, UpstreamId } from '@edgar/core';
import { z } from 'zod';
import { FactRef } from '../orchestrator/proposal';

/** What triage decides about a card assigned to Edgar: "work" goes on to a plan, "nothing" ends the run with the reason on the card, and "person" ends it and tells a person where questions go; it never asks first, since an assigned card means go. */
export const TriageAnswer = z.strictObject({
  decision: z.enum(['work', 'nothing', 'person']),
  reason: z.string().min(1).max(1000),
  facts: z.array(FactRef).max(20),
});
/** A triage answer that matched its schema. */
export type TriageAnswer = z.infer<typeof TriageAnswer>;

/** Where a malformed answer broke its schema: the path and the schema's issue code, never the value. */
export interface TriageIssue {
  readonly path: string;
  readonly code: string;
}

/** The triage decision Edgar acts on, with the schema issues when the answer was malformed. */
export type TriageVerdict = TriageAnswer & { readonly issues: readonly TriageIssue[] };

/**
 * Names a fact triage cited, for a prompt or a reason: a commit by its short id and repository, and each other kind by its id.
 * @param fact The fact.
 * @returns Its name.
 */
export function factName(fact: FactRef): string {
  switch (fact.kind) {
    case 'commit':
      return `commit ${fact.sha.slice(0, 12)} of ${fact.repository}`;
    case 'check':
      return `check run ${fact.checkRunId}`;
    case 'quote':
      return `quote ${fact.sha256.slice(0, 12)} of ${fact.artifactId}`;
    case 'memory':
      return `memory ${fact.id}`;
    default:
      fact satisfies never;
      throw new Error('unreachable');
  }
}

/** Whether a card's run changed anything, as the shared judge reads it. */
export type CardOutcome = 'changed' | 'nothing';

/** How many cards in a row that changed nothing stop the feeders, unless configured. */
export const defaultStreak = 5;

/**
 * Parses a model's triage answer; a malformed answer, such as an unknown decision, is "person", so a person decides rather than Edgar changing code on a reading it could not check, with its issue paths recorded and named in the reason.
 * @param value The answer, already decoded from JSON.
 * @returns The decision, reason and facts, plus the issues when the answer was malformed.
 */
export function parseTriage(value: unknown): TriageVerdict {
  const parsed = TriageAnswer.safeParse(value);
  if (parsed.success) return { ...parsed.data, issues: [] };
  const issues = parsed.error.issues.map((issue) => ({
    path: issue.path.length === 0 ? 'the top level' : issue.path.map(String).join('.'),
    code: issue.code,
  }));
  const where = [...new Set(issues.map((issue) => issue.path))].join(', ');
  return {
    decision: 'person',
    reason: `The triage answer could not be read (${where}), so a person should decide whether Edgar works on the card.`,
    facts: [],
    issues,
  };
}

/**
 * The shared judge: stops all feeders after a run of cards in a row that changed nothing.
 * @param outcomes The recorded outcomes of the last cards, oldest first.
 * @param limit How many cards in a row stop it; anything but a positive whole number is a bug and throws.
 * @returns Whether to stop, and the current streak of cards that changed nothing.
 */
export function judge(
  outcomes: readonly CardOutcome[],
  limit: number = defaultStreak,
): { readonly stop: boolean; readonly streak: number } {
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError('limit must be a positive whole number');
  const last = outcomes.findLastIndex((outcome) => outcome === 'changed');
  const streak = outcomes.length - 1 - last;
  return { stop: streak >= limit, streak };
}

/**
 * Builds the "seen" reaction the workflow queues before the model runs.
 * @param target The card.
 * @param operation The owed write's operation id, from core `operationId`.
 * @param queuedAt When it was queued.
 * @returns The owed write for the slot `reaction:seen`.
 */
export function seenWrite(target: UpstreamId, operation: string, queuedAt: Date): OwedWrite {
  return { operationId: operation, target, slot: 'reaction:seen', desired: 'eyes', queuedAt };
}
