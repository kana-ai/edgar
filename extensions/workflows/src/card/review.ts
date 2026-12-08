import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import {
  Bounced,
  bouncerFindingLimit,
  BouncerRisk,
  DropKind,
  Dropped,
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

/** A finding the bouncer upheld: its id alone, or its id with how the bouncer reproduced it, as evidence or, as its agent definition also words it, as the reason, the severity its proof shows, which a severity not in the scale leaves out, and whether only a person can check it. */
const Upheld = z.union([
  z.string(),
  z.strictObject({
    id: z.string(),
    evidence: Finding.shape.evidence,
    reason: Finding.shape.evidence,
    severity: z.enum(['blocker', 'major', 'minor', 'suggestion']).optional().catch(undefined),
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

/**
 * Names the severity the bouncer confirmed for a finding it upheld.
 * @param upheld The upheld entry.
 * @returns The id with the severity, or nothing when the entry gave none.
 */
function upheldSeverity(upheld: z.infer<typeof Upheld>): [string, Severity][] {
  return typeof upheld === 'string' || upheld.severity === undefined
    ? []
    : [[upheld.id, upheld.severity]];
}

/** A finding's severity. */
type Severity = NonNullable<z.infer<typeof Finding>['severity']>;

/** The merge risk as the review standard names it, `moderate` being the prompt's `medium`. */
const Risk = z
  .enum(['low', 'moderate', 'medium', 'high'])
  .transform((level) => (level === 'moderate' ? 'medium' : level));

/** A finding the bouncer dropped, by its id, with why and the kind of drop; a kind that is missing or not one of the closed kinds reads as none, and a duplicate names the finding it repeats in `of`, which a null leaves out. */
const DropEntry = z.strictObject({
  id: z.string(),
  kind: DropKind.optional().catch(undefined),
  reason: z.string().min(1),
  of: z.string().nullish(),
});

/** The bouncer's verdicts, with the `significant_paths` its review standard asks it to return read and left unused, since card.to-pr names no watched folders. */
const Verdicts = z.strictObject({
  upheld: z.array(Upheld),
  dropped: z.array(DropEntry),
  own: z.array(Finding).max(bouncerFindingLimit).default([]),
  risk: Risk,
  riskReason: BouncerRisk.shape.reason,
  significant_paths: z.array(z.string()).exactOptional(),
});

/** What the bouncer's verdicts for one round must carry besides a verdict for every finding: the evidence of each finding it upholds, and a kind for each it drops. */
type Demands = { readonly evidence: boolean; readonly kinds: boolean };

/** What a drop's kind is checked against: the findings a duplicate may repeat, those the round keeps upheld and the bouncer's own under the ids they end with, each reviewer finding's path, the paths the change touches, where no defect is unrelated, and the first failing lines on the base commit of each check that fails there the same way, the only proof a defect is not the change's. */
interface Scope {
  readonly kept: ReadonlySet<string>;
  readonly paths: ReadonlyMap<string, string>;
  readonly touched: ReadonlySet<string>;
  readonly onBase: readonly string[];
}

/**
 * Tells whether the base commit already has a defect in a file, the one proof that the change did not cause it: a check that fails the same way on the base commit quotes the file among its first failing lines there. Without it a finding is the change's, wherever it is.
 * shortcut: a finding is tied to a check only by its file in the check's quoted first failing lines on the base, at most 300 characters, so a failure quoted past them reads as no proof and the finding stays upheld, and the file is matched as a whole path, never inside a longer name such as `src/x.tsx`, though an absolute path or a deeper folder ending in the same path, such as `/repo/src/x.ts` or `lib/src/x.ts`, matches too; tie them by the check once a finding names the check that shows it.
 * @param scope What the finding is checked against.
 * @param path The finding's path, written one way.
 * @returns True when the base commit shows a failure in that file.
 */
function baseProof(scope: Pick<Scope, 'onBase'>, path: string): boolean {
  if (path === '') return false;
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = new RegExp(`(?:^|[^\\w.-])${escaped}(?![\\w-]|\\.\\w)`);
  return scope.onBase.some((lines) => whole.test(lines));
}

/**
 * Lists a defect the bouncer found itself as outside the change, so it is named and never fixed in the run, only on a card's change, in a file it does not touch, with the base proof; every other one is upheld, since a change can break a file it does not touch, and a person's pull request keeps every one.
 * shortcut: judged by file, not by line, since stored hunks count base lines and a finding's line is on the new side; judge by line once rounds keep the new side's ranges.
 * @param state The state with the reviewer's findings.
 * @param scope What the finding is checked against.
 * @param finding The bouncer's own finding.
 * @returns The drop, or nothing when the finding is upheld.
 */
function untouchedOwn(
  state: z.infer<typeof Findings>,
  scope: Scope,
  finding: z.infer<typeof Finding>,
): { finding: z.infer<typeof Finding>; reason: string; kind: 'unrelated' }[] {
  const path = segments(finding.path);
  if (state.context !== undefined || scope.touched.has(path) || !baseProof(scope, path)) return [];
  const reason =
    'The bouncer found it in a file the change does not touch, and a check fails the same way there on the base commit.';
  return [{ finding, reason, kind: 'unrelated' }];
}

/**
 * Names the bouncer's own findings apart from the reviewer's: one whose id a reviewer finding has is renamed `bouncer-<id>`.
 * @param state The state with the reviewer's findings.
 * @param verdicts The bouncer's verdicts.
 * @returns The bouncer's own findings under the ids they are kept with.
 */
function ownFindings(
  state: z.infer<typeof Findings>,
  verdicts: z.infer<typeof Verdicts>,
): z.infer<typeof Finding>[] {
  const taken = new Set(state.findings.map((finding) => finding.id));
  return verdicts.own.map((finding) =>
    taken.has(finding.id) ? { ...finding, id: `bouncer-${finding.id}` } : finding,
  );
}

/**
 * Reads what a round's drops are checked against: the upheld ids that stay upheld, those with evidence when every upheld finding must carry it, and the bouncer's own under the ids they are kept with, so a duplicate never names a finding that ends up dropped; the reviewer findings' paths; the paths the change touches, from the plan, the change's files and the last round's; and the first failing lines on the base commit of each check that fails there the same way.
 * @param state The state with the reviewer's findings.
 * @param verdicts The bouncer's verdicts.
 * @param evidenced Whether every upheld finding must carry its evidence.
 * @returns The scope.
 */
function scopeOf(
  state: z.infer<typeof Findings>,
  verdicts: z.infer<typeof Verdicts>,
  evidenced: boolean,
): Scope {
  const upheld = verdicts.upheld.filter((entry) => !evidenced || upheldEvidence(entry).length > 0);
  return {
    kept: new Set([
      ...upheld.map(upheldId),
      ...ownFindings(state, verdicts).map((finding) => finding.id),
    ]),
    paths: new Map(state.findings.map((finding) => [finding.id, segments(finding.path)])),
    touched: new Set(
      [
        ...state.plan.paths,
        ...(state.diffStat?.paths ?? []),
        ...(state.rounds.at(-1)?.changedPaths ?? []),
      ].map(segments),
    ),
    onBase: state.verify.checks.flatMap((check) =>
      check.failsOnBase === true && check.baseLines !== undefined ? [check.baseLines] : [],
    ),
  };
}

/**
 * Writes a path relative to the repository root one way, by its segments as `repositoryPath` reads them, with no empty or `.` segment, so `./src//x.ts` and `src/x.ts` are the same file.
 * @param path The path.
 * @returns The path written one way.
 */
export function segments(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .join('/');
}

/**
 * Names the kind of a drop the engine takes: one of the closed kinds, a duplicate only when it names another finding the round upholds or the bouncer found, and unrelated or preexisting only for a reviewer finding the base commit shows, as `baseProof` reads it, unrelated also only on a path the change does not touch.
 * @param entry The drop.
 * @param scope What the kind is checked against.
 * @returns The kind, or nothing when the drop has no kind the engine takes, so the finding is upheld.
 */
function dropKind(
  entry: z.infer<typeof DropEntry>,
  scope: Scope,
): z.infer<typeof DropKind> | undefined {
  if (entry.kind === 'duplicate') {
    const of = entry.of ?? undefined;
    return of !== undefined && of !== entry.id && scope.kept.has(of) ? 'duplicate' : undefined;
  }
  if (entry.kind === 'preexisting' || entry.kind === 'unrelated') {
    const path = scope.paths.get(entry.id);
    if (path === undefined || !baseProof(scope, path)) return undefined;
    return entry.kind === 'unrelated' && scope.touched.has(path) ? undefined : entry.kind;
  }
  return entry.kind;
}

/**
 * Lists what a verdict leaves out: a reviewer finding neither upheld nor dropped, an upheld finding without evidence when evidence is required, and a drop without a kind the engine takes when kinds are required, with, beside a duplicate among them, the id each of the bouncer's own findings renamed apart from a reviewer's is kept with.
 * @param state The state with the reviewer's findings.
 * @param value The bouncer's verdicts.
 * @param demands What the verdicts must carry.
 * @returns One gap each, with the list it is in and what is wrong.
 */
function gapsOf(
  state: z.infer<typeof Findings>,
  value: z.infer<typeof Verdicts>,
  demands: Demands,
): { readonly path: 'upheld' | 'dropped'; readonly message: string }[] {
  const named = new Set([...value.upheld.map(upheldId), ...value.dropped.map((entry) => entry.id)]);
  const scope = scopeOf(state, value, demands.evidence);
  const unkinded = demands.kinds
    ? value.dropped.filter((entry) => dropKind(entry, scope) === undefined)
    : [];
  return [
    ...state.findings
      .map((finding) => finding.id)
      .filter((id) => !named.has(id))
      .map((id) => ({ path: 'upheld' as const, message: `${id} is neither upheld nor dropped` })),
    ...(demands.evidence
      ? value.upheld
          .filter((entry) => upheldEvidence(entry).length === 0)
          .map((entry) => ({
            path: 'upheld' as const,
            message: `${upheldId(entry)} is upheld without evidence`,
          }))
      : []),
    ...unkinded.map((entry) => ({
      path: 'dropped' as const,
      message: `${entry.id} is dropped without a kind: ${kindRule}`,
    })),
    ...(unkinded.some((entry) => entry.kind === 'duplicate') ? renamedGaps(state, value) : []),
  ];
}

/**
 * Tells the bouncer the id each of its own findings is kept with when it reuses a reviewer finding's id, as `ownFindings` renames it, since a duplicate must name it that way and the bouncer never sees the new id.
 * @param state The state with the reviewer's findings.
 * @param value The bouncer's verdicts.
 * @returns One gap for each finding renamed.
 */
function renamedGaps(
  state: z.infer<typeof Findings>,
  value: z.infer<typeof Verdicts>,
): { readonly path: 'dropped'; readonly message: string }[] {
  const taken = new Set(state.findings.map((finding) => finding.id));
  return value.own
    .filter((finding) => taken.has(finding.id))
    .map(({ id }) => ({
      path: 'dropped' as const,
      message: `your own finding ${id} is kept as bouncer-${id}, so a duplicate of it names bouncer-${id}`,
    }));
}

/** What a drop's kind must be, as a verdict that lacks one is told. */
const kindRule = `name one of ${DropKind.options.join(', ')}; a duplicate names in "of" another finding you upheld or found, and unrelated or preexisting is only for a file a check that fails the same way on the base commit names among its failing lines there, unrelated also only for a file the change does not touch`;

/**
 * The bouncer's verdict shape for one round: every reviewer finding must be upheld or dropped by its id, so one left out goes back to the bouncer instead of counting as dropped; when the project turns `bounce_reads_first` on, every finding it upholds must carry its evidence, and on a first reply every drop must carry a kind the engine takes, so one without goes back too.
 * @param state The state with the reviewer's findings.
 * @param demands What the verdicts must carry.
 * @returns The schema.
 */
function verdictsFor(state: z.infer<typeof Findings>, demands: Demands) {
  return Verdicts.superRefine((value, check) => {
    for (const gap of gapsOf(state, value, demands))
      check.addIssue({ code: 'custom', path: [gap.path], message: gap.message });
  });
}

/** Why a finding the bouncer upheld without evidence, once it was asked again, is dropped. */
const noProof = 'The bouncer upheld it without evidence: no proof, no uphold.';

/** How a finding the bouncer dropped is recorded beside the finding: why, and the kind of drop. */
type Drop = Omit<z.infer<typeof Dropped>, 'finding'>;

/** Why a finding the bouncer neither upheld nor dropped is listed as dropped, which a verdict that passed its shape never leaves. */
const unjudged = 'The bouncer upheld neither this nor dropped it.';

/**
 * Sorts the bouncer's verdicts by reviewer finding: the ids it upheld, with their evidence, and the reason and kind of each it dropped; when every upheld finding must carry its evidence, one upheld without it is dropped as unreproduced, which only a reply asked again can give, since the first is sent back for it; a drop with no kind the engine takes, which also only a reply asked again can give, upholds the finding: no reason, no drop.
 * @param verdicts The bouncer's verdicts.
 * @param evidenced Whether every upheld finding must carry its evidence.
 * @param scope What each drop's kind is checked against.
 * @returns The ids kept, the evidence by id, and the drops by id.
 */
function sortedVerdicts(verdicts: z.infer<typeof Verdicts>, evidenced: boolean, scope: Scope) {
  const evidence = new Map(verdicts.upheld.flatMap(upheldEvidence));
  const named = verdicts.upheld.map(upheldId);
  const unkinded = verdicts.dropped.filter((entry) => dropKind(entry, scope) === undefined);
  const kept = new Set([
    ...named.filter((id) => !evidenced || evidence.has(id)),
    ...unkinded.map((entry) => entry.id),
  ]);
  const drops = new Map<string, Drop>([
    ...named
      .filter((id) => !kept.has(id))
      .map((id): [string, Drop] => [id, { reason: noProof, kind: 'unreproduced' }]),
    ...verdicts.dropped.flatMap((entry): [string, Drop][] => {
      const kind = dropKind(entry, scope);
      return kind === undefined ? [] : [[entry.id, { reason: entry.reason, kind }]];
    }),
  ]);
  return { kept, evidence, drops };
}

/**
 * Gives the severity the bouncer confirmed for a finding, to spread over the reviewer's.
 * @param severities The confirmed severities by id.
 * @param id The finding's id.
 * @returns The severity, or nothing.
 */
function severityOf(
  severities: ReadonlyMap<string, Severity>,
  id: string,
): { readonly severity?: Severity } {
  const severity = severities.get(id);
  return severity === undefined ? {} : { severity };
}

/**
 * Reads the bouncer's verdicts: a finding it upheld stays, rated with the severity the bouncer confirmed when it gave one, apart from the others when the bouncer's own verdict marks it as one only a person can check, since the reviewer's mark alone counts only when no bouncer ran, one it dropped goes with the reason and kind recorded, so a finding it did not reproduce never holds the loop open, the problems it found itself are upheld beside the reviewer's, and its risk of the change as it will ship is kept for the verifier; a reply that leaves a finding or the risk out, or drops one without a kind, goes back to the bouncer. With `bounce_reads_first` on, a reply that upholds a finding without evidence goes back too, and a reply asked again that still does drops that finding, so missing evidence never ends the run; a reply asked again that still drops one without a kind upholds it.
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
  const evidenced = stored.value.project.knobs.bounceReadsFirst;
  const first = stored.value.reask?.step !== 'bounce';
  const demands = { evidence: evidenced && first, kinds: first };
  const read = reread('bounce', reply, verdictsFor(stored.value, demands), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: verdicts, state } = read.value;
  const scope = scopeOf(state, verdicts, evidenced);
  const { kept, evidence, drops } = sortedVerdicts(verdicts, evidenced, scope);
  const found = ownFindings(state, verdicts);
  const outside = found.flatMap((finding) => untouchedOwn(state, scope, finding));
  const own = found.filter((finding) => !outside.some((drop) => drop.finding === finding));
  const marked = new Map(verdicts.upheld.flatMap(upheldPersonCheck));
  const severities = new Map(verdicts.upheld.flatMap(upheldSeverity));
  const confirmed = [
    ...state.findings.flatMap((finding) => {
      if (!kept.has(finding.id)) return [];
      const { personCheck: _reviewerMark, personNeeds: _reviewerNeeds, ...unmarked } = finding;
      const reproduced = evidence.get(finding.id);
      const rated = { ...unmarked, ...severityOf(severities, finding.id) };
      const proved = reproduced === undefined ? rated : { ...rated, evidence: reproduced };
      const needs = marked.get(finding.id);
      return [needs === undefined ? proved : { ...proved, personCheck: true as const, ...needs }];
    }),
    ...own,
  ];
  const dropped = state.findings
    .filter((finding) => !kept.has(finding.id))
    .map((finding) => ({ finding, ...(drops.get(finding.id) ?? { reason: unjudged }) }))
    .concat(outside);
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
