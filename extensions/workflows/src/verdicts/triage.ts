import { silenceReason, type OwedWrite, type UpstreamId } from '@edgar/core';
import { z } from 'zod';
import { FactRef } from '@edgar/agents';
import { clipUnits, PullWatch } from '@edgar/engine';
import { prose } from '../shared/messages';
import type { OtherCard } from '../shared/state';

/** A fact triage cites, or undefined for one that does not match any kind of fact, so one bad fact never sinks the decision. */
export const CitedFact = z.union([FactRef, z.unknown().transform(() => undefined)]);

/** The pull request a "review" decision names: its repository and number. */
const ReviewedPull = PullWatch.pick({ repository: true, number: true });

/** What a move or a close names as its proof: a file in a repository, of the project a move goes to or of the run's own project for a close, and one line of that file that shows the code, which Edgar checks on the default branch first. */
export const MoveProof = z.strictObject({
  repository: PullWatch.shape.repository,
  path: z.string().trim().min(1).max(500),
  quote: z.string().trim().min(1).max(300),
});
/** What a move or a close names as its proof. */
export type MoveProof = z.infer<typeof MoveProof>;

/** The most proof lines one close names. */
export const closeProofLimit = 5;

/** Why Edgar closes a finding itself: the finding is wrong, the code does not use what it names, or it is a risk to tolerate, since no fix exists and the code never reaches it, or the owner accepted it; never that a person accepts a risk, which is theirs to say. */
export const CloseReason = z.enum([...silenceReason.exclude(['accepted']).options, 'tolerable']);
/** Why Edgar closes a finding itself. */
export type CloseReason = z.infer<typeof CloseReason>;

/** The close of a scanner finding triage or the planner proposes: the note the scanner keeps, why, and from 1 to 5 lines of the run's own repository that show the code checked. A close stored before proofs were asked for has none, and a close with none is never taken, but for a risk to tolerate whose every finding the owner accepted. */
export const ProposedClose = z.strictObject({
  note: prose(160),
  reason: CloseReason,
  proof: z.array(MoveProof).max(closeProofLimit).default([]),
});
/** A close triage or the planner proposes. */
export type ProposedClose = z.infer<typeof ProposedClose>;

/** What an act only a person can do takes: a value they type, money, access such as a credential or an admin or console setting, a change to production, accepting or recording a risk, or an act that cannot be undone. */
export const PersonNeeds = z.enum([
  'input',
  'money',
  'access',
  'production',
  'risk',
  'irreversible',
]);
/** What an act only a person can do takes. */
export type PersonNeeds = z.infer<typeof PersonNeeds>;

/** A flag the model sets, or undefined for any other value, so it never sinks the decision. */
const Flag = z.union([z.boolean(), z.unknown().transform(() => undefined)]);

/** The longest name triage may give the run it waits for, as `TriageAnswer` reads `run`. */
const runNameLimit = 600;

/** What triage decides about a card assigned to Edgar: "work" goes on to a plan, "nothing" ends the run with the reason on the card, "person" ends it and tells a person where questions go, "review" asks for a review of the pull request it names and ends the run, "move" hands a finding to the project it names, and "wait" waits for the earlier run it names in `run`, by its card as `otherName` lists it, to plan, then triages again; "person" may say in `ask`, in one sentence, what the person must do, in `needs` what that act takes, and in `close` how to close the finding the card is in its scanner, with the lines of code that prove it, a close that cannot be read being left out, so it never sinks the decision; "move" may name in `proof` the file that shows the code is in the project it moves to, a proof that cannot be read being left out too; and "elsewhere" says a decline rests on the code being in another project; it never asks first, since an assigned card means go. Its reason is cut at a word past 1000 characters, since no step branches on it, and an answer that leaves its facts out cites none. */
export const TriageAnswer = z
  .strictObject({
    decision: z.enum(['work', 'nothing', 'person', 'review', 'move', 'wait']),
    reason: prose(1000),
    facts: z.array(CitedFact).max(20).default([]),
    pull: ReviewedPull.optional(),
    project: z.string().max(100).optional(),
    run: z.string().min(1).max(runNameLimit).optional(),
    ask: prose(1000).optional(),
    needs: z.union([PersonNeeds, z.unknown().transform(() => undefined)]).optional(),
    close: z.union([ProposedClose, z.unknown().transform(() => undefined)]).optional(),
    proof: z.union([MoveProof, z.unknown().transform(() => undefined)]).optional(),
    elsewhere: Flag.optional(),
  })
  .refine((answer) => answer.decision !== 'review' || answer.pull !== undefined, {
    path: ['pull'],
    message: 'A review names its pull request.',
  })
  .refine((answer) => answer.decision !== 'wait' || answer.run !== undefined, {
    path: ['run'],
    message: 'A wait names the run it waits for.',
  });
/** A triage answer that matched its schema. */
export type TriageAnswer = z.infer<typeof TriageAnswer>;

/** Where a malformed answer broke its schema: the path and the schema's issue code, never the value. */
export interface TriageIssue {
  readonly path: string;
  readonly code: string;
}

/** The triage decision Edgar acts on: the facts it cited that could be read, how many could not, the pull request a review names, the project a move names and the file it cites as proof, the run a wait names, and the schema issues when the answer was malformed. */
export interface TriageVerdict {
  readonly decision: TriageAnswer['decision'];
  readonly reason: string;
  readonly facts: readonly FactRef[];
  readonly pull?: z.infer<typeof ReviewedPull>;
  readonly project?: string;
  readonly run?: string;
  readonly ask?: string;
  readonly needs?: z.infer<typeof PersonNeeds>;
  readonly close?: z.infer<typeof ProposedClose>;
  readonly proof?: MoveProof;
  readonly elsewhere?: boolean;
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
 * Parses a model's triage answer; a fact that matches no kind is left out and counted, and a malformed answer, such as an unknown decision, is "work", so the planner reads the card itself and plans or declines, and nobody is asked, with its issue paths recorded and named in the reason.
 * @param value The answer, already decoded from JSON.
 * @returns The decision, reason, the facts that could be read and how many could not, plus the issues when the answer was malformed.
 */
export function parseTriage(value: unknown): TriageVerdict {
  const parsed = TriageAnswer.safeParse(value);
  if (parsed.success) {
    const {
      decision,
      reason,
      facts: cited,
      pull,
      project,
      run,
      ask,
      needs,
      close,
      proof,
      elsewhere,
    } = parsed.data;
    const facts = cited.flatMap((fact) => (fact === undefined ? [] : [fact]));
    const unreadable = cited.length - facts.length;
    return {
      decision,
      reason,
      facts,
      ...(pull === undefined ? {} : { pull }),
      ...(project === undefined ? {} : { project }),
      ...(run === undefined ? {} : { run }),
      ...(ask === undefined ? {} : { ask }),
      ...(needs === undefined ? {} : { needs }),
      ...(close === undefined ? {} : { close }),
      ...(proof === undefined ? {} : { proof }),
      ...(elsewhere === undefined ? {} : { elsewhere }),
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
    decision: 'work',
    reason: `The triage answer could not be read (${where}), so Edgar plans the card and the plan decides whether it needs a change.`,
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

/** The most times one run waits for an earlier run of its project to plan; past it, triage decides from what it reads. */
export const waitLimit = 6;

/** How long one wait for an earlier run lasts, in seconds. */
export const waitSeconds = 600;

/**
 * Lists the other cards whose runs have not planned yet: no planned paths and no pull request.
 * @param others The project's other open cards Edgar has runs for.
 * @returns Those cards, in the same order.
 */
export function unplanned(others: readonly OtherCard[]): readonly OtherCard[] {
  return others.filter((other) => other.paths === undefined && other.pull === undefined);
}

/**
 * Names another card as triage lists it and names it back: by its link, else its key, else its title cut to what triage may name it with, since a machine finding not filed yet, or a card on another mount, has neither link nor key.
 * @param other The other card.
 * @returns The name.
 */
export function otherName(other: Pick<OtherCard, 'title' | 'key' | 'url'>): string {
  return other.url ?? other.key ?? clipUnits(other.title, runNameLimit);
}

/**
 * Tells whether triage may wait for the run it names: the run has waited fewer than `waitLimit` times, and the named card is still open with a run that has not planned.
 * @param state The other cards as triage read them, and how many times the run waited.
 * @param run The card whose run triage waits for, as `otherName` lists it.
 * @returns True when the wait is allowed.
 */
export function waitable(
  state: { readonly others: readonly OtherCard[]; readonly waits?: number },
  run: string | undefined,
): boolean {
  if ((state.waits ?? 0) >= waitLimit || run === undefined) return false;
  const named = linkKey(run);
  return unplanned(state.others).some((other) => linkKey(otherName(other)) === named);
}

/**
 * Tells whether a name triage gave in its own "run" names exactly this other card, by its link, its key, or the name `otherName` lists it by, never by a part of one.
 * @param other The other card.
 * @param run The name triage gave.
 * @returns True when it names that card.
 */
export function namesCard(other: Pick<OtherCard, 'title' | 'key' | 'url'>, run: string): boolean {
  const named = linkKey(run);
  return [other.url, other.key, otherName(other)].some(
    (name) => name !== undefined && linkKey(name) === named,
  );
}

/**
 * Reduces a card's name to what tells two cards apart, so a name triage echoes with another case, spaces or a trailing slash still names the same card.
 * @param link The name, most often a link.
 * @returns The name trimmed, in lower case, without trailing slashes.
 */
function linkKey(link: string): string {
  return link.trim().toLowerCase().replace(/\/+$/, '');
}
