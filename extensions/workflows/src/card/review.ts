import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import {
  Bounced,
  bouncerFindingLimit,
  BouncerRisk,
  Finding,
  Findings,
  Reviewable,
  Reviewed,
  reviewerFindingLimit,
} from '../shared/state';
import { changedLines, diffStat, smallChangeLines } from '../verdicts/review';
import { bounded } from './claim';
import { current } from './guards';
import { prose } from '../shared/messages';
import { carried, Reply, reread } from '../shared/reply';

/** What the reviewer answers: its findings, or what kept it from reading the change. */
const ReviewAnswer = z.union([
  Findings.pick({ findings: true }),
  z.strictObject({ unreviewed: prose(1000) }),
]);

/**
 * Drops what a reviewer says it reproduced: only the bouncer reproduces a finding, and the bounce and fix prompts show its evidence as reproduced.
 * @param finding A reviewer's finding.
 * @returns The finding without evidence.
 */
function unproven({
  evidence: _evidence,
  ...finding
}: z.infer<typeof Finding>): z.infer<typeof Finding> {
  return finding;
}

/**
 * Puts what an earlier revision's review left open before the reviewer's findings, each with an id of its own, as the bouncer's own findings get one: every reviewer finding is kept, and the earlier ones fill only the room left.
 * @param reviewer The reviewer's findings.
 * @param recheck The findings left open earlier.
 * @returns The findings for the bouncer.
 */
function withRecheck(
  reviewer: readonly z.infer<typeof Finding>[],
  recheck: readonly z.infer<typeof Finding>[],
): z.infer<typeof Finding>[] {
  const taken = new Set(reviewer.map((finding) => finding.id));
  const room = recheck.slice(0, reviewerFindingLimit - reviewer.length);
  const own = room.map((finding) =>
    taken.has(finding.id) ? { ...finding, id: `earlier-${finding.id}` } : finding,
  );
  return [...own, ...reviewer];
}

/**
 * Reads the reviewer's findings, after what an earlier revision's review left open for the bouncer to uphold or drop again, with the size of the change's whole diff for the bouncer; a reviewer that could not read the change skips the bouncer, so its word is recorded as a round with no review and never dropped, and a second review of a small change that finds nothing skips it too, keeping the first round's risk, since the bouncer would only rate the change again.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The reviewer's reply.
 * @returns The state with the findings, the jump that records the unreviewed round, the jump back to the reviewer for a reply that does not match, or the stop.
 */
export async function reviewed(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Findings>
    | Jump<
        'round' | 'review',
        z.infer<typeof Findings> | z.infer<typeof Bounced> | z.infer<typeof Reviewable>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'review', Reviewable);
  if (!stored.ok) return stored;
  const read = reread('review', reply, ReviewAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: listed, state } = read.value;
  const { diff, delta: _delta, ...verified } = state;
  if ('findings' in listed) {
    const { recheck = [], ...rest } = verified;
    const findings = withRecheck(listed.findings.map(unproven), recheck);
    const risk = keptRisk(rest.rounds, diff, findings.length);
    if (risk === undefined) return ok({ ...rest, findings, diffStat: diffStat(diff) });
    const clean = { findings: [], upheld: [], dropped: [], unreviewed: null, risk };
    return ok(new Jump('round', { ...rest, ...clean }));
  }
  const { unreviewed } = listed;
  return ok(new Jump('round', { ...verified, findings: [], upheld: [], dropped: [], unreviewed }));
}

/**
 * The risk a clean second review of a small change keeps from the round before, so the bouncer does not run only to rate it again.
 * @param rounds The rounds so far.
 * @param diff The change's diff the reviewer read.
 * @param findings How many findings the reviewer listed.
 * @returns The earlier round's risk, or nothing when the bouncer must run.
 */
function keptRisk(
  rounds: z.infer<typeof Reviewable>['rounds'],
  diff: z.infer<typeof Reviewable>['diff'],
  findings: number,
): z.infer<typeof BouncerRisk> | undefined {
  if (findings > 0 || diff.cut || changedLines(diff.text) >= smallChangeLines) return undefined;
  return rounds.at(-1)?.risk;
}

/** A finding the bouncer upheld: its id alone, or its id with how the bouncer reproduced it, as evidence or, as its agent definition also words it, as the reason, and whether only a person can check it. */
const Upheld = z.union([
  z.string(),
  z.strictObject({
    id: z.string(),
    evidence: Finding.shape.evidence,
    reason: Finding.shape.evidence,
    personCheck: Finding.shape.personCheck,
    personNeeds: Finding.shape.personNeeds,
  }),
]);

/**
 * Names the id of a finding the bouncer upheld, in either shape.
 * @param upheld The upheld entry.
 * @returns Its id.
 */
function upheldId(upheld: z.infer<typeof Upheld>): string {
  return typeof upheld === 'string' ? upheld : upheld.id;
}

/**
 * Names how the bouncer reproduced a finding it upheld, from its evidence or else its reason.
 * @param upheld The upheld entry.
 * @returns The id with the evidence, or nothing when the entry gave none.
 */
function upheldEvidence(upheld: z.infer<typeof Upheld>): [string, string][] {
  if (typeof upheld === 'string') return [];
  const evidence = upheld.evidence ?? upheld.reason;
  return evidence === undefined ? [] : [[upheld.id, evidence]];
}

/** The merge risk as the review standard names it, `moderate` being the prompt's `medium`. */
const Risk = z
  .enum(['low', 'moderate', 'medium', 'high'])
  .transform((level) => (level === 'moderate' ? 'medium' : level));

/** The bouncer's verdicts, with the `significant_paths` its review standard asks it to return read and left unused, since card.to-pr names no watched folders. */
const Verdicts = z.strictObject({
  upheld: z.array(Upheld),
  dropped: z.array(z.strictObject({ id: z.string(), reason: z.string().min(1) })),
  own: z.array(Finding).max(bouncerFindingLimit).default([]),
  risk: Risk,
  riskReason: BouncerRisk.shape.reason,
  significant_paths: z.array(z.string()).exactOptional(),
});

/**
 * The bouncer's verdict shape for one round: every reviewer finding must be upheld or dropped by its id, so one left out goes back to the bouncer instead of counting as dropped, and when the project turns `bounce_reads_first` on, every finding it upholds must carry its evidence, so one with none goes back too.
 * @param ids The ids of the reviewer's findings.
 * @param evidenced Whether every upheld finding must carry its evidence.
 * @returns The schema.
 */
function verdictsFor(ids: readonly string[], evidenced: boolean) {
  return Verdicts.superRefine((value, check) => {
    const named = new Set([
      ...value.upheld.map(upheldId),
      ...value.dropped.map((entry) => entry.id),
    ]);
    for (const id of ids)
      if (!named.has(id))
        check.addIssue({
          code: 'custom',
          path: ['upheld'],
          message: `${id} is neither upheld nor dropped`,
        });
    if (!evidenced) return;
    for (const entry of value.upheld)
      if (upheldEvidence(entry).length === 0)
        check.addIssue({
          code: 'custom',
          path: ['upheld'],
          message: `${upheldId(entry)} is upheld without evidence`,
        });
  });
}

/** Why a finding the bouncer upheld without evidence, once it was asked again, is dropped. */
const noProof = 'The bouncer upheld it without evidence: no proof, no uphold.';

/**
 * Sorts the bouncer's verdicts by reviewer finding: the ids it upheld, with their evidence, and the reason of each it dropped; when every upheld finding must carry its evidence, one upheld without it is dropped as unproven, which only a reply asked again can give, since the first is sent back for it.
 * @param verdicts The bouncer's verdicts.
 * @param evidenced Whether every upheld finding must carry its evidence.
 * @returns The ids kept, the evidence by id, and the drop reasons by id.
 */
function sortedVerdicts(verdicts: z.infer<typeof Verdicts>, evidenced: boolean) {
  const evidence = new Map(verdicts.upheld.flatMap(upheldEvidence));
  const named = verdicts.upheld.map(upheldId);
  const kept = new Set(named.filter((id) => !evidenced || evidence.has(id)));
  const reasons = new Map([
    ...named.filter((id) => !kept.has(id)).map((id): [string, string] => [id, noProof]),
    ...verdicts.dropped.map((entry): [string, string] => [entry.id, entry.reason]),
  ]);
  return { kept, evidence, reasons };
}

/**
 * Reads the bouncer's verdicts: a finding it upheld stays, apart from the others when the bouncer's own verdict marks it as one only a person can check, since the reviewer's mark alone counts only when no bouncer ran, one it dropped goes with the reason recorded, so a finding it did not reproduce never holds the loop open, the problems it found itself are upheld beside the reviewer's, and its risk of the change as it will ship is kept for the verifier; a reply that leaves a finding or the risk out goes back to the bouncer. With `bounce_reads_first` on, a reply that upholds a finding without evidence goes back too, and a reply asked again that still does drops that finding, so missing evidence never ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The bouncer's reply.
 * @returns The state with upheld and dropped findings, the jump back to the bouncer for a reply that does not match, or the stop.
 */
export async function bounced(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Bounced> | Jump<'bounce', z.infer<typeof Findings>>, CallFailure>
> {
  const stored = await carried(ports, context, 'bounce', Findings);
  if (!stored.ok) return stored;
  const ids = stored.value.findings.map((finding) => finding.id);
  const evidenced = stored.value.project.knobs.bounceReadsFirst;
  const required = evidenced && stored.value.reask?.step !== 'bounce';
  const read = reread('bounce', reply, verdictsFor(ids, required), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: verdicts, state } = read.value;
  const { kept, evidence, reasons } = sortedVerdicts(verdicts, evidenced);
  const findings = state.findings;
  const taken = new Set(ids);
  const own = verdicts.own.map((finding) =>
    taken.has(finding.id) ? { ...finding, id: `bouncer-${finding.id}` } : finding,
  );
  const marked = new Map(verdicts.upheld.flatMap(upheldPersonCheck));
  const confirmed = [
    ...findings.flatMap((finding) => {
      if (!kept.has(finding.id)) return [];
      const { personCheck: _reviewerMark, personNeeds: _reviewerNeeds, ...unmarked } = finding;
      const reproduced = evidence.get(finding.id);
      const proved = reproduced === undefined ? unmarked : { ...unmarked, evidence: reproduced };
      const needs = marked.get(finding.id);
      return [needs === undefined ? proved : { ...proved, personCheck: true as const, ...needs }];
    }),
    ...own,
  ];
  const dropped = findings
    .filter((finding) => !kept.has(finding.id))
    .map((finding) => ({
      finding,
      reason: reasons.get(finding.id) ?? 'The bouncer upheld neither this nor dropped it.',
    }));
  const risk = { level: verdicts.risk, reason: verdicts.riskReason };
  return ok({ ...state, ...apart(confirmed), dropped, unreviewed: null, risk });
}

/**
 * Names the id of a finding the bouncer upheld as one only a person can check, with what only a person has for it.
 * @param upheld The upheld entry.
 * @returns The id with what it needs, or nothing when the entry does not mark it.
 */
function upheldPersonCheck(
  upheld: z.infer<typeof Upheld>,
): [string, Pick<z.infer<typeof Finding>, 'personNeeds'>][] {
  if (typeof upheld === 'string' || upheld.personCheck !== true) return [];
  return [[upheld.id, upheld.personNeeds === undefined ? {} : { personNeeds: upheld.personNeeds }]];
}

/**
 * Keeps the findings only a person can check apart from those upheld, so they never reach the fixer, never hold the review loop open and never block a push: every way a round's findings are upheld, with the bouncer or without it, splits them here. A mark that names no access or environment only a person has is no person check, since a choice between behaviours never is one, so that finding is upheld for the fixer without its mark.
 * @param confirmed Every finding upheld.
 * @returns The findings upheld, and the person checks when there are any.
 */
export function apart(confirmed: readonly z.infer<typeof Finding>[]): {
  readonly upheld: z.infer<typeof Finding>[];
  readonly personChecks?: z.infer<typeof Finding>[];
} {
  const person = (finding: z.infer<typeof Finding>) =>
    finding.personCheck === true && finding.personNeeds !== undefined;
  const personChecks = confirmed.filter(person);
  const upheld = confirmed
    .filter((finding) => !person(finding))
    .map(({ personCheck: _personCheck, personNeeds: _personNeeds, ...finding }) => finding);
  return personChecks.length === 0 ? { upheld } : { upheld, personChecks };
}

/**
 * Records the round's facts against the slot's tree as it is now, with the paths the fix before it changed, which verify read and no later state keeps; the local step after it decides.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The bounced state.
 * @param signal Stops the read of the tree.
 * @returns The state with the round appended, or the failure.
 */
export async function judged(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Bounced>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const {
    findings: _findings,
    diffStat: _diffStat,
    upheld,
    dropped,
    unreviewed,
    risk,
    personChecks,
    fixedPaths,
    ...rest
  } = state;
  const facts = {
    round: state.rounds.length + 1,
    changedPaths: [...tree.value.changed],
    hunks: bounded(tree.value.hunks),
    diffLines: tree.value.diffLines,
    fingerprint: tree.value.fingerprint,
    upheld,
    dropped,
    reReviewed: true,
    unreviewed,
    ...(risk === undefined ? {} : { risk }),
    ...(personChecks === undefined ? {} : { personChecks }),
    ...(fixedPaths === undefined ? {} : { fixedPaths }),
  };
  return ok({ ...rest, rounds: [...state.rounds, facts] });
}
