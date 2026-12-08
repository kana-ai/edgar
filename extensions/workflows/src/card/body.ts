import type { UntrustedText } from '@edgar/core';
import type { ReadyAction } from '../verdicts/ci';
import { code, cutAtWord, plain, scrub, sentence, stripped } from '../shared/messages';
import { partStatus } from './parts';
import type { Plan } from './plan';
import {
  findingKey,
  laterOf,
  leftOf,
  outsideFindings,
  settled,
  type DropKind,
  type DroppedFinding,
  type Finding,
  type RoundFacts,
} from '../verdicts/review';
import type { PartPull } from '../shared/ports';
import type { EvidenceEntry } from '../shared/state';
import { advisoryText, failsOnBaseText, type VerifyOutcome } from '../verdicts/verify';

/** The forge's CI as the body reports it: no CI, still running, the ready decision with the checks it read on the head and the checks the head before reported that had not reported on this one when CI decided, or why CI stopped with the checks it names. */
export type CiState =
  | { readonly kind: 'none' }
  | { readonly kind: 'running' }
  | (ReadyAction & {
      readonly unreported?: readonly string[];
      readonly checks?: readonly { readonly name: string; readonly verdict: string }[];
    })
  | {
      readonly kind: 'stopped';
      readonly reason: 'real_failures' | 'unverified' | 'unproved' | 'timed_out';
      readonly checks: readonly string[];
    };

/** What a pull request's title and body are built from: the plan, the card's title, the checks, the CI, the sentence that says what Edgar's checks ran with the lines a check failing on the base commit too fails with there, the base proof, the review rounds, the real defects outside the change carried across a plan sent back, what the verifier found no check proved, the issue it closes in its own repository, or null, the other cards of its batch, the diff lines past which the body calls it a large change, off at 0, the implementer's notes, or null, why no test fails on the base commit, or null, triage's reason as the cause, the verifier's risk with the checks only a person can run, which a verdict from before them lacks, the card the title and the first line name, when the repository is private, the other parts of a change across repositories, what the evidence providers gave, and the address their kept images are linked under, or null, the pull request's head with the newest head the pictures are known to show, absent before the pull request opened, whether the project turns review off, the decisions before the plan, why the pull request stays a draft and what to check when the verifier held it, or null, and the other pull requests a reviewer reads beside it: the one closed without merging that made the same change, when a person asked for it again after it closed, one closed without merging that changed some of the same lines differently, one the run waited for that merged first, and the open ones that change some of the same lines differently, which the run waited for until the wait ran out. */
export interface BodyInput {
  readonly plan: Plan;
  readonly cardTitle: UntrustedText;
  readonly verify: VerifyOutcome;
  readonly ci: CiState;
  readonly ran: { readonly text: string; readonly any: boolean; readonly onBase?: string };
  readonly test: { readonly name: string } | null;
  readonly proof: 'fails_on_base' | 'not_a_bug';
  readonly rounds: readonly RoundFacts[];
  readonly outsideDefects?: readonly Finding[];
  readonly untested: readonly { readonly what: string; readonly why: string }[];
  readonly closes: number | null;
  readonly alsoFixes: readonly { readonly title: UntrustedText; readonly url?: string }[];
  readonly largeDiffLines: number;
  readonly notes: string | null;
  readonly proofSkipped: string | null;
  readonly cause: string;
  readonly vetting: {
    readonly risk: Plan['risk'];
    readonly riskReason: string;
    readonly personChecks?: readonly string[];
    readonly decisions?: readonly { readonly what: string; readonly why: string }[];
  };
  readonly card: CardReference | undefined;
  readonly parts: readonly PartPull[];
  readonly evidence: readonly EvidenceEntry[];
  readonly publicAddress: string | null;
  readonly pictured?: Pictured;
  readonly reviewOff: boolean;
  readonly decisions: readonly {
    readonly question: string;
    readonly answer: string;
    readonly by?: 'edgar';
  }[];
  readonly held: string | null;
  readonly left: string | null;
  readonly reopens?: string;
  readonly touched?: string;
  readonly rebased?: string;
  readonly near?: readonly { readonly title: UntrustedText; readonly url: string }[];
}

const typePrefix =
  /^(?:feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert|bug-fix|improvement|security-fix|performance-fix)(?:\([^)]*\))?!?:\s*/i;

const noCi = "This repository has no CI. Readiness rests on Edgar's own checks listed above.";

const noCiNoChecks =
  'This repository has no CI, and Edgar ran no checks, so nothing ran this change.';

const unran =
  "No tests ran in CI: every check on the head commit skipped. Readiness rests on Edgar's own checks listed above.";

const baseOnly =
  "The repository's CI proves nothing about this change: each check that failed fails on the base commit too. Readiness rests on Edgar's own checks listed above.";

const fault = 'The fault was reproduced before the change, and is gone after it.';

const unproven = 'No test was shown to fail before the change';

/** A card as a pull request names it: its short key, such as ENG-412, when the tracker gave one, and its address when the body may link it, or null. */
export interface CardReference {
  readonly key: string | undefined;
  readonly url: string | null;
}

/** A short card key as people write it; any other key is left out, since it would go into the title as it is. */
const cardKey = /^[A-Z][A-Z0-9]{0,9}-\d{1,9}$/;

const typeNames = {
  'bug-fix': 'Bug-fix',
  improvement: 'Improvement',
  'security-fix': 'Security-fix',
  'performance-fix': 'Performance-fix',
} satisfies Record<Plan['type'], string>;

const riskNames = { low: 'Low', medium: 'Medium', high: 'High' } satisfies Record<
  Plan['risk'],
  string
>;

/**
 * Makes a model's summary inert as markdown and keeps its paragraphs.
 * @param text The summary.
 * @returns The paragraphs, each on one line, a blank line between them.
 */
function paragraphs(text: string): string {
  return paragraphList(text).join('\n\n');
}

/**
 * Makes model text inert as markdown and splits it into its paragraphs.
 * @param text The text.
 * @returns The paragraphs, each on one line, empty ones left out.
 */
function paragraphList(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map(plain)
    .filter((paragraph) => paragraph !== '');
}

const draftStays = 'The pull request stays a draft.';

/**
 * Describes the forge's CI in sentences that stay true until the body is updated once with CI's outcome.
 * @param ci The CI state.
 * @param checked Whether Edgar ran any check, so "listed above" names something.
 * @returns The lines.
 */
function ciLines(ci: CiState, checked: boolean): string[] {
  const none = checked ? noCi : noCiNoChecks;
  switch (ci.kind) {
    case 'none':
      return [none];
    case 'running':
      return [
        "Edgar marks this pull request ready for review only after the repository's CI passes.",
      ];
    case 'ready':
      if (ci.basis === 'edgar_verify' && ci.baseFailing.length > 0)
        return [
          baseOnly,
          ...ci.baseFailing.map((name) => `- ${code(name)} fails on the base commit too.`),
        ];
      if (ci.basis === 'edgar_verify') return [(ci.checks ?? []).length > 0 ? unran : none];
      return [
        "The repository's CI passed on the head commit.",
        ...skippedOf(ci).map(
          (name) => `- ${code(name)} did not run on the head commit: it skipped.`,
        ),
        ...ci.flaky.map((name) => `- ${code(name)} failed, then passed on a rerun.`),
        ...ci.baseFailing.map((name) => `- ${code(name)} fails on the base commit too.`),
        ...(ci.unreported ?? []).map(
          (name) =>
            `- ${code(name)} ran on the commit before but had not reported on this one when CI decided.`,
        ),
      ];
    case 'stopped':
      return [stoppedLine(ci.reason, ci.checks.map(code).join(', '))];
    default:
      ci satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Names the CI checks that skipped on the head, which ran nothing and prove nothing.
 * @param ci The ready decision, with the checks it read.
 * @returns The names.
 */
function skippedOf(ci: Extract<CiState, { readonly kind: 'ready' }>): string[] {
  return (ci.checks ?? [])
    .filter((check) => check.verdict === 'skipped')
    .map((check) => check.name);
}

/**
 * Says why CI stopped and that the pull request stays a draft.
 * @param reason Why CI stopped.
 * @param checks The checks it names, as code spans joined by commas, or empty.
 * @returns The line.
 */
function stoppedLine(
  reason: 'real_failures' | 'unverified' | 'unproved' | 'timed_out',
  checks: string,
): string {
  const named = checks === '' ? '' : `: ${checks}`;
  switch (reason) {
    case 'real_failures':
      return `The repository's CI failed on the head commit${named}. ${draftStays}`;
    case 'unverified':
      return `This repository has no CI and Edgar ran no checks, so nothing tested this change. ${draftStays}`;
    case 'unproved':
      return `Edgar's own checks proved nothing about this change: each one that ran fails on the base commit too or is advisory, or none ran while the repository's CI fails only where the base commit fails too. ${draftStays}`;
    case 'timed_out':
      return `The repository's CI did not finish in the time this workspace allows${named === '' ? '' : `${named} still ran`}. ${draftStays}`;
    default:
      reason satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Counts what one word names, in the plural past one.
 * @param count The count.
 * @param word The word, singular.
 * @returns The count and the word.
 */
function counted(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

/**
 * Names one check and its verdict, with whether it fails the same way on the base commit and whether it is advisory.
 * @param check The check.
 * @returns The bold name and the verdict.
 */
function checkLine(check: BodyInput['verify']['checks'][number]): string {
  const base = check.failsOnBase === true ? `, and ${failsOnBaseText}` : '';
  const advisory = check.advisory === true ? `, ${advisoryText}` : '';
  return `- **${plain(check.name)}** ${check.verdict}${base}${advisory}`;
}

/**
 * What was verified: the test written for the fault failing before the change, said to be gone after it only when that test itself passed among the checks on the change, then each check that passed.
 * @param input The body input.
 * @returns One list item each.
 */
function verifiedItems(input: BodyInput): string[] {
  const { test } = input;
  const reproduced = input.proof === 'fails_on_base' && test !== null;
  const gone =
    reproduced &&
    input.verify.checks.some((check) => check.name === test.name && check.verdict === 'passed');
  const proof = gone
    ? fault
    : `The test written for the fault, ${test?.name ?? ''}, failed before the change.`;
  return [
    ...(reproduced ? [`- **${plain(proof)}**`] : []),
    ...input.verify.checks.filter((check) => check.verdict === 'passed').map(checkLine),
  ];
}

/**
 * What was not verified: what the verifier found untested, each check that did not pass, and the missing base proof with its reason when given.
 * @param input The body input.
 * @returns One list item each, a bold title with an indented explanation when there is one.
 */
function gapItems(input: BodyInput): string[] {
  const reason = input.proofSkipped === null ? [] : [`  ${sentence(plain(input.proofSkipped))}`];
  return [
    ...input.untested.map(
      (entry) => `- **${sentence(plain(entry.what))}**\n  ${sentence(plain(entry.why))}`,
    ),
    ...input.verify.checks.filter((check) => check.verdict !== 'passed').map(checkLine),
    ...(input.proof === 'not_a_bug' ? [[`- **${unproven}.**`, ...reason].join('\n')] : []),
  ];
}

/**
 * Says what Edgar's checks ran, in the sentence the card comment and the verifier read too, with the lines a check failing on the base commit too fails with there, then the CI.
 * @param input The body input.
 * @returns The lines.
 */
function checkedLines(input: BodyInput): string[] {
  const { text, any, onBase = '' } = input.ran;
  return [onBase === '' ? text : `${text} ${onBase}`, '', ...ciLines(input.ci, any)];
}

/**
 * A fold a reviewer opens: its summary, then its lines.
 * @param summary The summary.
 * @param lines The lines, none for no fold.
 * @returns The fold's lines and a blank line, or none.
 */
function fold(summary: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const content = lines.at(-1) === '' ? lines.slice(0, -1) : lines;
  return ['<details>', `<summary>${summary}</summary>`, '', ...content, '', '</details>', ''];
}

/**
 * A fold of things counted in its summary, such as "Verified - 2 things".
 * @param name What the fold holds.
 * @param items One list item each.
 * @returns The fold's lines, or none when there is nothing in it.
 */
function countedFold(name: string, items: readonly string[]): string[] {
  return fold(`${name} - ${counted(items.length, 'thing')}`, items);
}

/**
 * A bold-led paragraph: the title, then the lines, on the same line when they open with a word or a number, else after a blank line, so a list or a heading still renders.
 * @param title The title, with no full stop.
 * @param lines The lines, none for no section.
 * @returns The section's lines and a blank line, or none.
 */
function section(title: string, lines: readonly string[]): string[] {
  const [first, ...rest] = lines;
  if (first === undefined) return [];
  const lead = `**${title}.**`;
  const inline = /^[\p{L}\p{N}]/u.test(first);
  return [...(inline ? [`${lead} ${first}`] : [lead, '', first]), ...rest, ''];
}

/**
 * Lists findings as a reviewer reads them.
 * @param findings The findings.
 * @returns One line each: the path and the summary.
 */
function listed(findings: readonly Finding[]): string[] {
  return findings.map((finding) => `- ${code(finding.path)}: ${plain(finding.summary)}`);
}

/**
 * Says the review did not read the final version, never quoting the reviewer's reason, which can name internal tools; the run page keeps it.
 * @param rounds The review rounds, oldest first.
 * @returns The line, or nothing when the last review read the change.
 */
function unreadLines(rounds: readonly RoundFacts[]): string[] {
  if ((rounds.at(-1)?.unreviewed ?? null) === null) return [];
  const earlier = rounds.slice(0, -1).some((round) => round.unreviewed === null);
  return [
    earlier
      ? 'The last review could not run on the final version, and a person opened it as it is; an earlier round reviewed an earlier version.'
      : 'No review read this change: the review could not run, and a person opened it as it is.',
  ];
}

/** What the review rounds did, as the review fold tells it: the findings fixed, those sent to the fixer still open, those left for later, which no fix round answered, the drops apart from the real defects found outside the change, each of which is named once however many rounds found it. */
interface ReviewFacts {
  readonly fixed: readonly Finding[];
  readonly open: readonly Finding[];
  readonly later: readonly Finding[];
  readonly dropped: readonly DroppedFinding[];
  readonly outside: readonly Finding[];
  readonly unread: readonly string[];
  readonly read: number;
}

/** The heading each kind of drop is listed under, in plain words; a drop stored before kinds existed is listed as dropped with no reason recorded, and the real defects outside the change come last under their own. */
const dropHeadings = {
  disproved: 'Checked and not a defect:',
  unreproduced: 'Could not be reproduced:',
  taste: 'A matter of taste, not a defect:',
  duplicate: 'The same as another finding:',
  unknown: 'Dropped by a second reading, reason not recorded:',
} satisfies Record<Exclude<DropKind, 'unrelated' | 'preexisting'> | 'unknown', string>;

/**
 * Lists the findings a fix answered: each one a round sent to the fixer that the round after it did not uphold again, by path and summary, once each, and never one the last round upholds, by path and summary or reworded on lines that overlap it in the same file, so a finding still open is never called fixed, even after a round that skipped it.
 * @param rounds The review rounds, oldest first.
 * @returns The findings fixed.
 */
function fixedOf(rounds: readonly RoundFacts[]): Finding[] {
  const fixed = new Map<string, Finding>();
  rounds.slice(0, -1).forEach((_round, index) => {
    const again = new Set((rounds[index + 1]?.upheld ?? []).map(findingKey));
    const left = new Set(rounds[index]?.left ?? []);
    for (const finding of settled(rounds, index).fix)
      if (!again.has(findingKey(finding)) && !left.has(finding.id))
        fixed.set(findingKey(finding), finding);
  });
  const open = rounds.at(-1)?.upheld ?? [];
  for (const finding of open) fixed.delete(findingKey(finding));
  return [...fixed.values()].filter((finding) => !open.some((last) => overlaps(finding, last)));
}

/**
 * Tells whether two findings are about overlapping lines of the same file; a finding with no lines overlaps nothing.
 * @param one A finding.
 * @param other Another finding.
 * @returns True when they share a file and a line.
 */
function overlaps(one: Finding, other: Finding): boolean {
  if (one.path !== other.path || one.line === undefined || other.line === undefined) return false;
  return one.line.start <= other.line.end && other.line.start <= one.line.end;
}

/**
 * Reads what the review rounds did: the findings fixed, the ones sent to the fixer still open, the ones left for later, the ones the bouncer dropped with their kinds, the real defects found outside the change, the line for a review that did not read the final version, and how many rounds read the change.
 * @param input The review rounds, oldest first, and the real defects outside the change carried across a plan sent back.
 * @returns The facts.
 */
function reviewFacts(input: Pick<BodyInput, 'rounds' | 'outsideDefects'>): ReviewFacts {
  const { rounds } = input;
  const fixed = fixedOf(rounds);
  const sent = settled(rounds, rounds.length - 1).fix;
  const keys = new Set(sent.map(findingKey));
  const open = [...sent, ...leftOf(rounds).filter((finding) => !keys.has(findingKey(finding)))];
  const answered = new Set([...fixed, ...open].map(findingKey));
  return {
    fixed,
    open,
    later: laterOf(rounds).filter((finding) => !answered.has(findingKey(finding))),
    dropped: rounds
      .flatMap((round) => round.dropped)
      .filter((entry) => entry.kind !== 'unrelated' && entry.kind !== 'preexisting'),
    outside: outsideFindings(input),
    unread: unreadLines(rounds),
    read: rounds.filter((round) => round.unreviewed === null).length,
  };
}

/**
 * Lists the drops under the heading of their kind, each heading only when it has some, then the real defects outside the change.
 * @param facts What the rounds did.
 * @returns The lines.
 */
function droppedLines(facts: Pick<ReviewFacts, 'dropped' | 'outside'>): string[] {
  const kinds = Object.entries(dropHeadings).flatMap(([kind, heading]) => {
    const found = facts.dropped.filter((entry) => (entry.kind ?? 'unknown') === kind);
    return found.length === 0 ? [] : ['', heading, ...listed(found.map((entry) => entry.finding))];
  });
  const outside = facts.outside.length === 0 ? [] : ['', outsideHeading, ...listed(facts.outside)];
  return [...kinds, ...outside];
}

/** The heading of the minor findings left for later: no fix round answered them, so they are never called fixed. */
const laterHeading = 'Minor findings left for later, not fixed in this change:';

/** The heading of the real defects the review found that the change did not cause, in code it neither touches nor calls or already on the base commit. */
const outsideHeading = 'Real defects this change did not cause, not fixed here:';

/**
 * Sums up the review rounds, or says review is turned off: how many read the change with the findings upheld, fixed and dropped, and the real defects found outside the change, then the findings fixed, the ones still open when the review stopped short of clean, and the drops grouped by kind; "found nothing" only when the last review read the change and raised nothing at all.
 * @param facts What the rounds did.
 * @param off Whether the project turns review off, so no reviewer read the change.
 * @returns The lines of the fold.
 */
function reviewLines(facts: ReviewFacts, off: boolean): string[] {
  if (off) return ['Review is turned off for this project, so no reviewer read this change.'];
  const { fixed, open, later, dropped, outside, unread, read } = facts;
  const quiet = read > 0 && fixed.length + open.length + later.length === 0 && unread.length === 0;
  const found = dropped.length + outside.length;
  const elsewhere =
    outside.length === 0 ? '' : `, ${counted(outside.length, 'real defect')} outside this change`;
  return [
    ...(read === 0
      ? []
      : [
          `${counted(read, 'review round')}: ${counted(fixed.length + open.length + later.length, 'finding')} upheld, ${fixed.length} fixed, ${dropped.length} dropped${elsewhere}.`,
          '',
        ]),
    ...unread,
    ...(read === 0 && unread.length === 0 ? ['No review round ran on this change.'] : []),
    ...(quiet && found === 0 ? ['The review found nothing to fix.'] : []),
    ...(quiet && found > 0 ? ['Nothing was fixed after review.'] : []),
    ...(fixed.length === 0 ? [] : ['Fixed after review:', ...listed(fixed)]),
    ...(open.length === 0
      ? []
      : [
          ...(fixed.length === 0 ? [] : ['']),
          'Still open when the review stopped, not fixed:',
          ...listed(open),
        ]),
    ...(later.length === 0
      ? []
      : [...(fixed.length + open.length === 0 ? [] : ['']), laterHeading, ...listed(later)]),
    ...droppedLines(facts),
  ].filter((line, index) => index > 0 || line !== '');
}

/**
 * Says in a few words what the review did, for the fold's summary a reviewer sees without opening it.
 * @param facts What the rounds did.
 * @param off Whether the project turns review off.
 * @returns The summary after "Code review - ".
 */
function reviewSummary(facts: ReviewFacts, off: boolean): string {
  if (off) return 'turned off for this project';
  const { fixed, open, later, dropped, outside, unread, read } = facts;
  if (read === 0) return 'no review read this change';
  const rounds = counted(read, 'round');
  if (
    fixed.length + open.length + later.length + dropped.length + outside.length + unread.length ===
    0
  )
    return `${rounds}, nothing to fix`;
  const parts = [
    `${fixed.length} fixed`,
    ...(open.length === 0 ? [] : [`${open.length} still open`]),
    ...(later.length === 0 ? [] : [`${later.length} left for later`]),
    ...(dropped.length === 0 ? [] : [`${dropped.length} dropped`]),
    ...(outside.length === 0 ? [] : [`${outside.length} outside this change`]),
    ...(unread.length === 0 ? [] : ['the final version not reviewed']),
  ];
  return `${rounds}: ${parts.join(', ')}`;
}

/** What the review rounds of a change were, and whether its project turns review off. */
type ReviewInput = Pick<BodyInput, 'rounds' | 'reviewOff' | 'outsideDefects'>;

/**
 * The review's summary and its lines, which its fold in the body and its comment on the pull request both show, so the two never tell a reviewer different things.
 * @param input The rounds and whether review is off.
 * @returns The summary, starting "Code review - ", and the lines.
 */
function reviewParts(input: ReviewInput): {
  readonly summary: string;
  readonly lines: string[];
} {
  const facts = reviewFacts(input);
  return {
    summary: `Code review - ${reviewSummary(facts, input.reviewOff)}`,
    lines: reviewLines(facts, input.reviewOff),
  };
}

/**
 * The review's own fold, first among the folds, so a reviewer sees from its summary alone that the review ran and what it did.
 * @param input The rounds and whether review is off.
 * @returns The fold's lines.
 */
function reviewFold(input: ReviewInput): string[] {
  const { summary, lines } = reviewParts(input);
  return fold(summary, lines);
}

/**
 * The comment that tells a pull request's readers what the review did: the fold's summary, then its lines, open rather than folded.
 * @param input The rounds and whether review is off.
 * @returns The comment's markdown.
 */
export function reviewComment(input: ReviewInput): string {
  const { summary, lines } = reviewParts(input);
  return [summary, '', ...lines].join('\n').trimEnd();
}

/**
 * Tells a reviewer the change is large when the last round's diff is over the limit; never blocks it.
 * @param input The rounds and the limit, 0 for no notice.
 * @param files How many paths the change touches.
 * @returns The line, or none.
 */
function largeLines(input: BodyInput, files: number): string[] {
  const lines = input.rounds.at(-1)?.diffLines ?? 0;
  if (input.largeDiffLines === 0 || lines <= input.largeDiffLines) return [];
  const across = `${files} ${files === 1 ? 'file' : 'files'}`;
  return [`${lines} lines across ${across}. Read it in parts.`];
}

/** A provider's reference to one of its files: `evidence:<file name>`, the name ending in no dot so a full stop after it is not taken. */
const fileReference = /evidence:([A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9_-])?)/g;

/** A markdown image whose address is such a reference. */
const imageReference =
  /!\[[^\]\n]*\]\(evidence:([A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9_-])?)\)/g;

const keptWithRun = '(image kept with the run)';

/**
 * Turns each `evidence:<file name>` in a section into the public address of that image, or, when there is none to link, into a plain note; a markdown image with no address becomes the note alone.
 * @param section The cleaned section.
 * @param images The public names of the provider's images by file name.
 * @param publicAddress The address the images are linked under, or null.
 * @returns The section with every reference rewritten.
 */
function linked(
  section: string,
  images: Readonly<Record<string, string>>,
  publicAddress: string | null,
): string {
  const addressOf = (file: string) => {
    const name = Object.hasOwn(images, file) ? images[file] : undefined;
    return publicAddress === null || name === undefined
      ? undefined
      : `${publicAddress}/pub/${name}`;
  };
  return section
    .replace(imageReference, (whole, file: string) =>
      addressOf(file) === undefined ? keptWithRun : whole,
    )
    .replace(fileReference, (_whole, file: string) => addressOf(file) ?? keptWithRun);
}

/** The pull request's head, the newest head the pictures are known to show, absent when none was checked, and the head the first pictures were taken at, absent for a state stored before it was kept. */
export interface Pictured {
  readonly head: string;
  readonly shown: string | undefined;
  readonly first: string | undefined;
}

/**
 * Names the commit a section was taken at, and, when the head moved since, whether the later pushes changed nothing it shows or may have.
 * @param take The commit.
 * @param pictured The head and the newest head known to show it, when known.
 * @returns The line.
 */
function takenLine(take: string, pictured: Pictured | undefined): string {
  const taken = `Taken at ${code(take.slice(0, 7))}`;
  if (pictured === undefined || pictured.head === take) return `${taken}.`;
  return pictured.shown === pictured.head
    ? `${taken}; the later pushes changed nothing these pictures show.`
    : `${taken}, before the latest push.`;
}

/**
 * What the providers gave, which the body shows at the top: one line with its code for each that gave none, and the sections of the others, each with what must never reach a pull request dropped, mentions put in code spans and each file reference linked, its lines, links and images kept, and the commit it was taken at, with whether the head still shows it.
 * @param evidence What the providers gave.
 * @param publicAddress The address kept images are linked under, or null.
 * @param pictured The pull request's head and the newest head the pictures are known to show, when known.
 * @returns The lines, each section and note followed by a blank line, or none when no provider gave one.
 */
export function evidenceLines(
  evidence: BodyInput['evidence'],
  publicAddress: string | null,
  pictured?: Pictured,
): string[] {
  return evidence.flatMap((entry) => {
    if ('failure' in entry)
      return [
        `The evidence from ${code(entry.mount)} could not be collected: ${code(entry.failure)}.`,
        '',
      ];
    const quiet = stripped(entry.section).replace(
      /(?<![\w/`])@[\w-]+/g,
      (mention) => `\`${mention}\``,
    );
    const section = linked(quiet, entry.images ?? {}, publicAddress).trim();
    if (section === '') return [];
    const take = entry.take ?? pictured?.first;
    const taken = take === undefined ? [] : [takenLine(take, pictured), ''];
    return [section, '', ...taken];
  });
}

/**
 * The card's key when it is a short card key.
 * @param card The card, or undefined.
 * @returns The key, or undefined.
 */
function keyOf(card: CardReference | undefined): string | undefined {
  const key = card?.key;
  return key !== undefined && cardKey.test(key) ? key : undefined;
}

/**
 * The first line: the card by its key, linked when the body may link it, else its source by name, then the kind of change.
 * shortcut: names the source by its address's domain, such as aikido for app.aikido.dev, since the run input does not carry the feeder's name; use that name once it does.
 * @param card The card, or undefined.
 * @param type The kind of change.
 * @returns The line.
 */
function headLine(card: CardReference | undefined, type: Plan['type']): string {
  const kind = typeNames[type];
  const key = keyOf(card);
  const address = card?.url ?? null;
  const url = address === null ? null : URL.parse(address);
  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    return key === undefined ? kind : `${key} (${kind})`;
  const label = key ?? plain(url.hostname.split('.').at(-2) ?? url.hostname);
  const href = url.href.replaceAll('(', '%28').replaceAll(')', '%29');
  return `[${label}](${href}) (${kind})`;
}

/**
 * The risk the plan gave, and the verifier's when it differs.
 * @param input The plan and the verifier's risk.
 * @returns The lines of the section.
 */
function riskLines(input: BodyInput): string[] {
  const { plan, vetting } = input;
  const line = `${riskNames[plan.risk]}: ${sentence(plain(plan.riskReason))}`;
  if (vetting.risk === plan.risk && vetting.riskReason === plan.riskReason) return [line];
  return [
    line,
    '',
    `The verifier rated it ${riskNames[vetting.risk]}: ${sentence(plain(vetting.riskReason))}`,
  ];
}

/**
 * The pull request's title from the plan: scrubbed, with no type prefix, cut at a word within 72 characters, after the card's short key when it has one.
 * @param plan The plan.
 * @param card The card the title names, or undefined.
 * @returns The title.
 */
export function pullTitle(plan: Plan, card?: CardReference): string {
  const title = cutAtWord(scrub(plan.title).replace(typePrefix, ''), 72);
  const key = keyOf(card);
  return key === undefined ? title : `${key}: ${title}`;
}

/**
 * The lines that name the other pull requests a reviewer reads beside this one: the same change closed before, which a person asked for again, one closed before that changed some of the same lines differently, one the run waited for that merged first, and the open ones that change some of the same lines differently.
 * @param input The body input.
 * @returns The lines, none when there are none.
 */
function relatedLines(
  input: Pick<BodyInput, 'reopens' | 'rebased' | 'touched' | 'near'>,
): string[] {
  const near = input.near ?? [];
  return [
    ...(input.reopens === undefined
      ? []
      : [
          `A person asked for this change again on the card; the same change was closed without merging in ${scrub(input.reopens)}.`,
          '',
        ]),
    ...(input.rebased === undefined
      ? []
      : [
          `A pull request I waited for, ${scrub(input.rebased)}, merged first and changes some of the same lines, so this change starts from it and holds only what is left.`,
          '',
        ]),
    ...(input.touched === undefined
      ? []
      : [
          `A pull request closed without merging, ${scrub(input.touched)}, changed some of the same lines differently.`,
          '',
        ]),
    ...(near.length === 0
      ? []
      : [
          'These open pull requests change some of the same lines differently; I waited 3 days for them, so review them together:',
          ...near.map((pull) => `- ${code(pull.title)}: ${scrub(pull.url)}`),
          '',
        ]),
  ];
}

/**
 * The section that links the other parts of a change across repositories, each by the pull request it opened, how it ended without one, or as not opened yet.
 * @param parts The other parts.
 * @returns The lines, or none for a change in one repository.
 */
function partLines(parts: BodyInput['parts']): string[] {
  if (parts.length === 0) return [];
  return section('One change across repositories', [
    'This pull request is one part of a change. Review and merge it together with the other parts:',
    ...parts.map((part) => `- ${code(part.repository)}: ${partStatus(part, scrub)}`),
  ]);
}

/**
 * One line per question the planner asked before the plan, with its answer and who gave it.
 * @param decisions The decisions, oldest first.
 * @returns The lines, none when nothing was asked.
 */
function decisionLines(decisions: BodyInput['decisions']): string[] {
  return decisions.map(
    (decision) =>
      `- ${plain(decision.question)} ${plain(decision.answer)} (${decision.by === 'edgar' ? "Edgar's own recommendation; nobody was asked" : 'a person decided'})`,
  );
}

/**
 * The folded details: why, the cause, the decisions taken before the plan, the other cards it fixes, a notice when the change is large, the rest of what changed and the files, how it was checked, the implementer's notes, the risk and the new tests a reviewer should read.
 * @param input The body input.
 * @param rest The paragraphs of what changed after the first.
 * @returns The lines inside the fold.
 */
function detailLines(input: BodyInput, rest: readonly string[]): string[] {
  const { plan } = input;
  const changed = input.rounds.at(-1)?.changedPaths ?? plan.paths;
  const files = changed.map((path) => `- ${code(path)}`);
  const cause = paragraphs(input.cause);
  return [
    ...section('Why', [`This change answers the request ${code(input.cardTitle)}.`]),
    ...section('Cause', cause === '' ? [] : [cause]),
    ...section('Decisions before the plan', decisionLines(input.decisions)),
    ...section(
      'Also fixes',
      input.alsoFixes.map(
        (other) =>
          `- ${code(other.title)}${other.url === undefined ? '' : `: ${scrub(other.url)}`}`,
      ),
    ),
    ...section('Large change', largeLines(input, changed.length)),
    ...section('What changed', [...rest.flatMap((line) => [line, '']), ...files]),
    ...section('How it was checked', checkedLines(input)),
    ...section('Notes from the implementer', input.notes === null ? [] : [paragraphs(input.notes)]),
    ...section('Risk', riskLines(input)),
    ...section(
      'What a reviewer should look at',
      plan.tests.map((test) => `- The new test: ${plain(test)}`),
    ),
  ];
}

/**
 * Builds a pull request's title and body as reviewers read them: the card and the kind of change, the gist of what changed, why it stays a draft when the verifier held it, each check a person must run before the merge, in the open, each choice between behaviours Edgar decided itself with why, the issue it closes, the closed pull request it makes again, the other parts of a change across repositories and the evidence, such as screenshots, then a fold of the code review whose summary says what it did, a fold of what was verified, a fold of what was not, and a fold with the rest.
 * @param input The plan, the card, the card's title, verify's outcome, the CI state, the base proof, the rounds, the untested list and the issue it closes.
 * @returns The title, at most 72 characters after the card's key, and the markdown body.
 */
export function pullText(input: BodyInput): { readonly title: string; readonly body: string } {
  const { plan } = input;
  const [gist, ...rest] = paragraphList(plan.summary);
  const body = [
    headLine(input.card, plan.type),
    '',
    ...(gist === undefined ? [] : [gist, '']),
    ...(input.held === null ? [] : [input.held, '']),
    ...(input.left === null ? [] : [input.left, '']),
    ...section(
      'Checks a person must run',
      (input.vetting.personChecks ?? []).map((check) => `- ${plain(check)}`),
    ),
    ...section(
      'Decisions EDGAR made',
      (input.vetting.decisions ?? []).map(({ what, why }) => `- ${plain(what)}: ${plain(why)}`),
    ),
    ...(input.closes === null ? [] : [`Closes #${input.closes}.`, '']),
    ...relatedLines(input),
    ...partLines(input.parts),
    ...evidenceLines(input.evidence, input.publicAddress, input.pictured),
    ...reviewFold(input),
    ...countedFold('Verified', verifiedItems(input)),
    ...countedFold('Not verified', gapItems(input)),
    ...fold('More details', detailLines(input, rest)),
  ];
  return { title: pullTitle(plan, input.card), body: body.join('\n').trimEnd() };
}
