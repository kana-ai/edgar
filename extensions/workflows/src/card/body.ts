import type { UntrustedText } from '@edgar/core';
import type { ReadyAction } from '../verdicts/ci';
import { cutAtWord, sentence } from '../shared/messages';
import type { Plan } from './plan';
import type { Finding, RoundFacts } from '../verdicts/review';
import type { EvidenceEntry } from '../shared/state';
import { advisoryText, failsOnBaseText, type VerifyOutcome } from '../verdicts/verify';

/** The forge's CI as the body reports it: no CI, still running, the ready decision, or why CI stopped with the checks it names. */
export type CiState =
  | { readonly kind: 'none' }
  | { readonly kind: 'running' }
  | ReadyAction
  | {
      readonly kind: 'stopped';
      readonly reason: 'real_failures' | 'unverified' | 'timed_out';
      readonly checks: readonly string[];
    };

/** What a pull request's title and body are built from: the plan, the card's title, the checks, the CI, the base proof, the review rounds, what the verifier found no check proved, the issue it closes in its own repository, or null, the other cards of its batch, the diff lines past which the body calls it a large change, off at 0, the implementer's notes, or null, why no test fails on the base commit, or null, triage's reason as the cause, the verifier's risk, the card's address to link when the repository is private, or null, the other parts of a change across repositories, what the evidence providers gave, and the address their kept images are linked under, or null, and whether the project turns review off. */
export interface BodyInput {
  readonly plan: Plan;
  readonly cardTitle: UntrustedText;
  readonly verify: VerifyOutcome;
  readonly ci: CiState;
  readonly proof: 'fails_on_base' | 'not_a_bug';
  readonly rounds: readonly RoundFacts[];
  readonly untested: readonly { readonly what: string; readonly why: string }[];
  readonly closes: number | null;
  readonly alsoFixes: readonly { readonly title: UntrustedText; readonly url: string }[];
  readonly largeDiffLines: number;
  readonly notes: string | null;
  readonly proofSkipped: string | null;
  readonly cause: string;
  readonly vetting: { readonly risk: Plan['risk']; readonly riskReason: string };
  readonly card: string | null;
  readonly parts: readonly { readonly repository: string; readonly url: string | null }[];
  readonly evidence: readonly EvidenceEntry[];
  readonly publicAddress: string | null;
  readonly reviewOff: boolean;
}

const denied = [
  /<!--[\s\S]*?(-->|$)/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /(?<![\w.-])\/(srv|home|Users)\/\S*/g,
  /https?:\/\/(?:[\w-]+\.)*(?:linear\.app|atlassian\.net|asana\.com|trello\.com|clickup\.com|youtrack\.cloud)(?:\/\S*)?/gi,
  /\b(?!(?:UTF|SHA|ISO|RFC|CVE|GHSA)-)[A-Z][A-Z0-9]{1,9}-\d+\b/g,
  /edgar:\S*/gi,
];

const typePrefix =
  /^(?:feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert|bug-fix|improvement|security-fix|performance-fix)(?:\([^)]*\))?!?:\s*/i;

const noCi = "This repository has no CI. Readiness rests on Edgar's own checks listed above.";

const noCiNoChecks =
  'This repository has no CI, and Edgar ran no checks, so nothing ran this change.';

const fault = 'The fault was reproduced before the change and is gone after it.';

const unproven = 'No test was shown to fail before the change';

const riskNames = { low: 'Low', medium: 'Medium', high: 'High' } satisfies Record<
  Plan['risk'],
  string
>;

/**
 * Drops what must never reach a pull request: HTML comments, run ids, internal paths, tracker URLs,
 * card ids and Edgar markers. Drops instead of refusing, so a card title that carries such text still gets a pull request.
 * @param text The text.
 * @returns The text with each match removed, its lines kept.
 */
function stripped(text: string): string {
  return denied.reduce((clean, pattern) => clean.replace(pattern, ''), text);
}

/**
 * Drops what must never reach a pull request, then folds whitespace to one line.
 * @param text The text.
 * @returns The text with each match removed, on one line.
 */
function scrub(text: string): string {
  return stripped(text).replace(/\s+/g, ' ').trim();
}

/**
 * Puts text in an inline code span, where mentions, links and HTML do nothing.
 * @param text The text.
 * @returns The scrubbed text in backticks.
 */
function code(text: string): string {
  return `\`${scrub(text).replaceAll('`', "'")}\``;
}

/**
 * Makes model text inert as markdown: escapes markup characters and puts mentions in code spans.
 * @param text The text.
 * @returns The scrubbed, escaped text.
 */
function plain(text: string): string {
  return scrub(text)
    .replace(/[\\`*_[\]<>#!|~]/g, (mark) => `\\${mark}`)
    .replace(/@[\w-]+/g, (mention) => `\`${mention}\``);
}

/**
 * Makes a model's summary inert as markdown and keeps its paragraphs.
 * @param text The summary.
 * @returns The paragraphs, each on one line, a blank line between them.
 */
function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map(plain)
    .filter((paragraph) => paragraph !== '')
    .join('\n\n');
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
      if (ci.basis === 'edgar_verify') return [none];
      return [
        "The repository's CI passed on the head commit.",
        ...ci.flaky.map((name) => `- ${code(name)} failed, then passed on a rerun.`),
        ...ci.baseFailing.map((name) => `- ${code(name)} fails on the base commit too.`),
      ];
    case 'stopped':
      return [stoppedLine(ci.reason, ci.checks.map(code).join(', '))];
    default:
      ci satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says why CI stopped and that the pull request stays a draft.
 * @param reason Why CI stopped.
 * @param checks The checks it names, as code spans joined by commas, or empty.
 * @returns The line.
 */
function stoppedLine(reason: 'real_failures' | 'unverified' | 'timed_out', checks: string): string {
  const named = checks === '' ? '' : `: ${checks}`;
  switch (reason) {
    case 'real_failures':
      return `The repository's CI failed on the head commit${named}. ${draftStays}`;
    case 'unverified':
      return `This repository has no CI and Edgar ran no checks, so nothing tested this change. ${draftStays}`;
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
 * Lists Edgar's checks, the base proof when it holds or why there is none, and the CI.
 * @param input The body input.
 * @returns The lines of the section.
 */
function checkedLines(input: BodyInput): string[] {
  const checks =
    input.verify.checks.length === 0
      ? ['Edgar ran no checks: the project lists none.']
      : input.verify.checks.map(
          (check) =>
            `- ${code(check.name)}: ${check.verdict}${check.failsOnBase === true ? `, and ${failsOnBaseText}` : ''}${check.advisory === true ? `, ${advisoryText}` : ''}`,
        );
  const proved = input.proof === 'fails_on_base' && input.verify.verdict === 'passed';
  const reason = input.proofSkipped === null ? '' : `: ${plain(input.proofSkipped)}`;
  return [
    ...checks,
    ...(proved ? ['', fault] : []),
    ...(input.proof === 'not_a_bug' ? ['', sentence(`${unproven}${reason}`)] : []),
    '',
    ...ciLines(input.ci, input.verify.checks.length > 0),
  ];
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

/**
 * Sums up the review rounds, or says review is turned off: how many read the change with the findings upheld, fixed and dropped, then the findings fixed, the ones still open when a person shipped as it is, and each one a second reading set aside; "found nothing" only when the last review read the change and raised nothing at all.
 * @param rounds The review rounds, oldest first; every round but the last had its upheld findings fixed.
 * @param off Whether the project turns review off, so no reviewer read the change.
 * @returns The lines of the section.
 */
function reviewLines(rounds: readonly RoundFacts[], off: boolean): string[] {
  if (off) return ['Review is turned off for this project, so no reviewer read this change.'];
  const fixed = rounds.slice(0, -1).flatMap((round) => round.upheld);
  const open = rounds.at(-1)?.upheld ?? [];
  const dropped = rounds.flatMap((round) => round.dropped.map((entry) => entry.finding));
  const unread = unreadLines(rounds);
  const quiet = fixed.length === 0 && open.length === 0 && unread.length === 0;
  const read = rounds.filter((round) => round.unreviewed === null).length;
  const upheld = fixed.length + open.length;
  return [
    ...(read === 0
      ? []
      : [
          `${counted(read, 'review round')}: ${counted(upheld, 'finding')} upheld, ${fixed.length} fixed, ${dropped.length} dropped.`,
          '',
        ]),
    ...unread,
    ...(quiet && dropped.length === 0 ? ['The review found nothing to fix.'] : []),
    ...(quiet && dropped.length > 0 ? ['Nothing was fixed after review.'] : []),
    ...(fixed.length === 0 ? [] : ['Fixed after review:', ...listed(fixed)]),
    ...(open.length === 0
      ? []
      : ['', "Still open, shipped as it is at a person's request:", ...listed(open)]),
    ...(dropped.length === 0
      ? []
      : ['', 'Set aside by a second reading, not fixed:', ...listed(dropped)]),
  ].filter((line, index) => index > 0 || line !== '');
}

/**
 * Tells a reviewer the change is large when the last round's diff is over the limit; never blocks it.
 * @param input The rounds and the limit, 0 for no notice.
 * @param files How many paths the change touches.
 * @returns The section's lines, or none.
 */
function largeLines(input: BodyInput, files: number): string[] {
  const lines = input.rounds.at(-1)?.diffLines ?? 0;
  if (input.largeDiffLines === 0 || lines <= input.largeDiffLines) return [];
  const across = `${files} ${files === 1 ? 'file' : 'files'}`;
  return ['## Large change', `${lines} lines across ${across}. Read it in parts.`, ''];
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

/**
 * The evidence the providers gave: each section with what must never reach a pull request dropped, mentions put in code spans and each file reference linked, its lines, links and images kept, then a one-line note for each provider that gave none.
 * @param evidence What the providers gave.
 * @param publicAddress The address kept images are linked under, or null.
 * @returns The section's lines, or none when no provider gave anything.
 */
function evidenceLines(evidence: BodyInput['evidence'], publicAddress: string | null): string[] {
  const sections = evidence.flatMap((entry) => {
    if (!('section' in entry)) return [];
    const quiet = stripped(entry.section).replace(
      /(?<![\w/`])@[\w-]+/g,
      (mention) => `\`${mention}\``,
    );
    const section = linked(quiet, entry.images ?? {}, publicAddress).trim();
    return section === '' ? [] : [section, ''];
  });
  const notes = evidence.flatMap((entry) =>
    'failure' in entry
      ? [`- The evidence from ${code(entry.mount)} could not be collected: ${code(entry.failure)}.`]
      : [],
  );
  if (sections.length === 0 && notes.length === 0) return [];
  return ['## Evidence', ...sections, ...notes, ...(notes.length === 0 ? [] : [''])];
}

/**
 * The card's address when it is a web link, to link from the body of a private repository's pull request.
 * @param card The card's address, or null.
 * @returns The line and a blank line, or none.
 */
function cardLines(card: string | null): string[] {
  const url = card === null ? null : URL.parse(card);
  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:')) return [];
  return [`The card: <${url.href}>`, ''];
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
 * The pull request's title from the plan: scrubbed, with no type prefix, cut at a word within 72 characters.
 * @param plan The plan.
 * @returns The title.
 */
export function pullTitle(plan: Plan): string {
  return cutAtWord(scrub(plan.title).replace(typePrefix, ''), 72);
}

/**
 * The section that links the other parts of a change across repositories, each by the pull request it opened, or as not opened yet.
 * @param parts The other parts.
 * @returns The lines, or none for a change in one repository.
 */
function partLines(parts: BodyInput['parts']): string[] {
  if (parts.length === 0) return [];
  return [
    '## One change across repositories',
    'This pull request is one part of a change. Review and merge it together with the other parts:',
    ...parts.map(
      (part) =>
        `- ${code(part.repository)}: ${part.url === null ? 'not opened yet' : scrub(part.url)}`,
    ),
    '',
  ];
}

/**
 * Builds a pull request's title and body: why first, with the card's link for a private repository and the other parts of a change across repositories, then the cause, a notice when the change is large, then the files changed, how it was checked, the
 * evidence, the review, what was not verified, the risk and the new tests a reviewer should read.
 * @param input The plan, the card's title, verify's outcome, the CI state, the base proof, the rounds, the untested list and the issue it closes.
 * @returns The title, at most 72 characters, and the markdown body.
 */
export function pullText(input: BodyInput): { readonly title: string; readonly body: string } {
  const { plan } = input;
  const changed = input.rounds.at(-1)?.changedPaths ?? plan.paths;
  const cause = paragraphs(input.cause);
  const body = [
    '## Why',
    `This change answers the request ${code(input.cardTitle)}.`,
    '',
    ...cardLines(input.card),
    ...(input.closes === null ? [] : [`Closes #${input.closes}.`, '']),
    ...partLines(input.parts),
    ...(cause === '' ? [] : ['## Cause', cause, '']),
    ...(input.alsoFixes.length === 0
      ? []
      : [
          '## Also fixes',
          ...input.alsoFixes.map((other) => `- ${code(other.title)}: ${scrub(other.url)}`),
          '',
        ]),
    ...largeLines(input, changed.length),
    '## What changed',
    paragraphs(plan.summary),
    '',
    ...changed.map((path) => `- ${code(path)}`),
    '',
    '## How it was checked',
    ...checkedLines(input),
    '',
    ...evidenceLines(input.evidence, input.publicAddress),
    '## Code review',
    ...reviewLines(input.rounds, input.reviewOff),
    '',
    ...(input.untested.length === 0
      ? []
      : [
          '## Not verified',
          ...input.untested.map((entry) => `- ${plain(entry.what)}: ${sentence(plain(entry.why))}`),
          '',
        ]),
    ...(input.notes === null ? [] : ['## Notes from the implementer', paragraphs(input.notes), '']),
    '## Risk',
    ...riskLines(input),
    ...(plan.tests.length === 0
      ? []
      : [
          '',
          '## What a reviewer should look at',
          ...plan.tests.map((test) => `- The new test: ${plain(test)}`),
        ]),
  ];
  return { title: pullTitle(plan), body: body.join('\n') };
}
