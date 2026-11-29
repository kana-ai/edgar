import type { UntrustedText } from '@edgar/core';
import type { ReadyAction } from './ci';
import { cutAtWord, sentence } from './messages';
import type { Plan } from './plan';
import type { Finding, RoundFacts } from './review';
import { failsOnBaseText, type VerifyOutcome } from './verify';

/** The forge's CI as the body reports it: no CI, still running, or the ready decision. */
export type CiState = { readonly kind: 'none' } | { readonly kind: 'running' } | ReadyAction;

/** What a pull request's title and body are built from: the plan, the card's title, the checks, the CI, the base proof, the review rounds, what the verifier found no check proved, the issue it closes in its own repository, or null, the other cards of its batch, the diff lines past which the body calls it a large change, off at 0, and the implementer's notes, or null. */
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

const riskNames = { low: 'Low', medium: 'Medium', high: 'High' } satisfies Record<
  Plan['risk'],
  string
>;

/**
 * Drops what must never reach a pull request: HTML comments, run ids, internal paths, tracker URLs,
 * card ids and Edgar markers, then folds whitespace to one line. Drops instead of refusing, so a card
 * title that carries such text still gets a pull request.
 * @param text The text.
 * @returns The text with each match removed.
 */
function scrub(text: string): string {
  return denied
    .reduce((clean, pattern) => clean.replace(pattern, ''), text)
    .replace(/\s+/g, ' ')
    .trim();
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

/**
 * Describes the forge's CI in sentences that stay true, since the body is never edited after it opens.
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
    default:
      ci satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Lists Edgar's checks, the base proof when it holds, and the CI.
 * @param input The body input.
 * @returns The lines of the section.
 */
function checkedLines(input: BodyInput): string[] {
  const checks =
    input.verify.checks.length === 0
      ? ['Edgar ran no checks: the project lists none.']
      : input.verify.checks.map(
          (check) =>
            `- ${code(check.name)}: ${check.verdict}${check.failsOnBase === true ? `, and ${failsOnBaseText}` : ''}`,
        );
  const proved = input.proof === 'fails_on_base' && input.verify.verdict === 'passed';
  return [
    ...checks,
    ...(proved ? ['', fault] : []),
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
 * Sums up the review rounds: the findings fixed, the ones still open when a person shipped as it is, and each one a second reading set aside; "found nothing" only when the last review read the change and raised nothing at all.
 * @param rounds The review rounds, oldest first; every round but the last had its upheld findings fixed.
 * @returns The lines of the section.
 */
function reviewLines(rounds: readonly RoundFacts[]): string[] {
  const fixed = rounds.slice(0, -1).flatMap((round) => round.upheld);
  const open = rounds.at(-1)?.upheld ?? [];
  const dropped = rounds.flatMap((round) => round.dropped.map((entry) => entry.finding));
  const unread = unreadLines(rounds);
  const quiet = fixed.length === 0 && open.length === 0 && unread.length === 0;
  return [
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

/**
 * The pull request's title from the plan: scrubbed, with no type prefix, cut at a word within 72 characters.
 * @param plan The plan.
 * @returns The title.
 */
export function pullTitle(plan: Plan): string {
  return cutAtWord(scrub(plan.title).replace(typePrefix, ''), 72);
}

/**
 * Builds a pull request's title and body: why first, a notice when the change is large, then the files changed, how it was checked, the
 * review, what was not verified, the risk and the new tests a reviewer should read.
 * @param input The plan, the card's title, verify's outcome, the CI state, the base proof, the rounds, the untested list and the issue it closes.
 * @returns The title, at most 72 characters, and the markdown body.
 */
export function pullText(input: BodyInput): { readonly title: string; readonly body: string } {
  const { plan } = input;
  const changed = input.rounds.at(-1)?.changedPaths ?? plan.paths;
  const body = [
    '## Why',
    `This change answers the request ${code(input.cardTitle)}.`,
    '',
    ...(input.closes === null ? [] : [`Closes #${input.closes}.`, '']),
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
    '## Code review',
    ...reviewLines(input.rounds),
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
    `${riskNames[plan.risk]}: ${sentence(plain(plan.riskReason))}`,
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
