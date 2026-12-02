import { silenceReason, type OwedWrite, type UpstreamId } from '@edgar/core';
import { z } from 'zod';
import { FactRef } from '@edgar/agents';
import { PullWatch } from '@edgar/engine';
import { prose } from '../shared/messages';

/** A fact triage cites, or undefined for one that does not match any kind of fact, so one bad fact never sinks the decision. */
const CitedFact = z.union([FactRef, z.unknown().transform(() => undefined)]);

/** The pull request a "review" decision names: its repository and number. */
const ReviewedPull = PullWatch.pick({ repository: true, number: true });

/** The close of a scanner finding triage proposes to a person: the note the scanner keeps, and why; never that a person accepts the risk, which is theirs to say. */
export const ProposedClose = z.strictObject({
  note: prose(160),
  reason: silenceReason.exclude(['accepted']),
});

/** What triage decides about a card assigned to Edgar: "work" goes on to a plan, "nothing" ends the run with the reason on the card, "person" ends it and tells a person where questions go, "review" asks for a review of the pull request it names and ends the run, and "move" hands a finding to the project it names; "person" may say in `ask`, in one sentence, what the person must do, and in `close` how to close the finding the card is in its scanner, a close that cannot be read being left out, so it never sinks the decision; it never asks first, since an assigned card means go. Its reason is cut at a word past 1000 characters, since no step branches on it. */
export const TriageAnswer = z
  .strictObject({
    decision: z.enum(['work', 'nothing', 'person', 'review', 'move']),
    reason: prose(1000),
    facts: z.array(CitedFact).max(20),
    pull: ReviewedPull.optional(),
    project: z.string().max(100).optional(),
    ask: prose(1000).optional(),
    close: z.union([ProposedClose, z.unknown().transform(() => undefined)]).optional(),
  })
  .refine((answer) => answer.decision !== 'review' || answer.pull !== undefined, {
    path: ['pull'],
    message: 'A review names its pull request.',
  });
/** A triage answer that matched its schema. */
export type TriageAnswer = z.infer<typeof TriageAnswer>;

/** Where a malformed answer broke its schema: the path and the schema's issue code, never the value. */
export interface TriageIssue {
  readonly path: string;
  readonly code: string;
}

/** The triage decision Edgar acts on: the facts it cited that could be read, how many could not, the pull request a review names, the project a move names, and the schema issues when the answer was malformed. */
export interface TriageVerdict {
  readonly decision: TriageAnswer['decision'];
  readonly reason: string;
  readonly facts: readonly FactRef[];
  readonly pull?: z.infer<typeof ReviewedPull>;
  readonly project?: string;
  readonly ask?: string;
  readonly close?: z.infer<typeof ProposedClose>;
  readonly unreadable: number;
  readonly issues: readonly TriageIssue[];
}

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

/**
 * Parses a model's triage answer; a fact that matches no kind is left out and counted, and a malformed answer, such as an unknown decision, is "person", so a person decides rather than Edgar changing code on a reading it could not check, with its issue paths recorded and named in the reason.
 * @param value The answer, already decoded from JSON.
 * @returns The decision, reason, the facts that could be read and how many could not, plus the issues when the answer was malformed.
 */
export function parseTriage(value: unknown): TriageVerdict {
  const parsed = TriageAnswer.safeParse(value);
  if (parsed.success) {
    const { decision, reason, facts: cited, pull, project, ask, close } = parsed.data;
    const facts = cited.flatMap((fact) => (fact === undefined ? [] : [fact]));
    const unreadable = cited.length - facts.length;
    return {
      decision,
      reason,
      facts,
      ...(pull === undefined ? {} : { pull }),
      ...(project === undefined ? {} : { project }),
      ...(ask === undefined ? {} : { ask }),
      ...(close === undefined ? {} : { close }),
      unreadable,
      issues: [],
    };
  }
  const issues = parsed.error.issues.map((issue) => ({
    path: issue.path.length === 0 ? 'the top level' : issue.path.map(String).join('.'),
    code: issue.code,
  }));
  const where = [...new Set(issues.map((issue) => issue.path))].join(', ');
  return {
    decision: 'person',
    reason: `The triage answer could not be read (${where}), so a person should decide whether Edgar works on the card.`,
    ask: 'My triage answer could not be read, so please decide whether I work on this card',
    facts: [],
    unreadable: 0,
    issues,
  };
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
