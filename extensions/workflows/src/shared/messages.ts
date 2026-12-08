import {
  answerWhere,
  type ChangeKind,
  type NoticeCard,
  type NoticePerson,
  type NoticePull,
} from '@edgar/core';
import type { QueuedNotice } from '@edgar/engine';
import { z } from 'zod';
import type { Plan } from '../card/plan';
import type { QuestionOption } from './ports';
import type { EvidenceEntry, LandedPull, RunInput } from './state';
import { advisoryText, failsOnBaseText } from '../verdicts/verify';

/** Every notice but the ready notice, which only an announcement carries. */
type OtherNotice = Exclude<QueuedNotice, { readonly kind: 'pulls_ready' }>;

/**
 * Adds sentences to a question, just before where to answer.
 * @param prompt The question.
 * @param said The sentences.
 * @returns The question with the sentences.
 */
function added(prompt: string, said: string): string {
  const at = prompt.lastIndexOf(answerWhere);
  return at === -1 ? `${prompt} ${said}` : `${prompt.slice(0, at)}${said} ${prompt.slice(at)}`;
}

/**
 * Adds Edgar's recommended answer to a question, just before where to answer.
 * @param prompt The question.
 * @param label The recommended answer's label.
 * @returns The question with the recommendation.
 */
export function recommended(prompt: string, label: string): string {
  return added(prompt, `I recommend: ${label}.`);
}

/** A question a person is asked: the full text the card and the web app show, and the one sentence a chat channel shows instead. */
export interface Asking {
  readonly prompt: string;
  readonly brief: string;
}

/** The most characters a brief holds, as earlier versions kept every question a channel saw. */
const longestBrief = 240;

/** A sentence break inside a text: an end stop, a space, then more words. */
const sentenceBreak = /[.!?]\s+\S/;

/**
 * Joins what happened and the choice into the one sentence a chat channel asks, taking the first account of what happened that fits, and for a question that is one sentence, so a brief is never cut and a question is never a statement with a question after it; with none that fits, the choice stands alone.
 * @param choice The choice, a question such as "Should I try once more, or stop?".
 * @param happened What happened, longest first, each without its full stop.
 * @returns The sentence, ending in the choice's question mark.
 */
export function briefOf(choice: string, ...happened: readonly string[]): string {
  const ask = `${choice.charAt(0).toLowerCase()}${choice.slice(1)}`;
  const asking = choice.trim().endsWith('?');
  for (const said of happened) {
    let head = said.replace(/\s+/g, ' ').trim();
    while (head.endsWith('.') || head.endsWith(' ')) head = head.slice(0, -1);
    const joined = `${head}; ${ask}`;
    const one = !asking || !sentenceBreak.test(head);
    if (head !== '' && joined.length <= longestBrief && one) return joined;
  }
  return choice;
}

/**
 * Takes a model's own question as the brief when it is one sentence on one line that fits and ends in a question mark, and the fallback otherwise, so a brief is never cut.
 * @param question The model's question.
 * @param fallback The brief to use instead.
 * @returns The brief.
 */
export function ownBrief(question: string, fallback: string): string {
  const folded = question.replace(/\s+/g, ' ').trim();
  const one = folded.endsWith('?') && !sentenceBreak.test(folded.slice(0, -1));
  return folded.length <= longestBrief && one ? folded : fallback;
}

/** The choice a parked CI repair or catch-up offers. */
const onceMoreChoice = 'Should I try once more, or stop?';

/** What a card says when a person answered stop: no pull request was opened, since both person waits come before the branch. */
export const stoppedText = "Stopped as asked. I didn't open a pull request.";

const changes = {
  'bug-fix': 'bug_fix',
  improvement: 'improvement',
  'security-fix': 'security_fix',
  'performance-fix': 'performance_fix',
} satisfies Record<Plan['type'], ChangeKind>;

const levels = {
  low: 'low',
  medium: 'moderate',
  high: 'high',
} satisfies Record<Plan['risk'], 'low' | 'moderate' | 'high'>;

/**
 * Folds whitespace and makes the text a sentence: a capital first letter and an ending.
 * @param text The text, often a model's reason.
 * @returns The text on one line, starting with a capital and ending with a full stop unless it already ends a sentence.
 */
export function sentence(text: string): string {
  const folded = text.replace(/\s+/g, ' ').trim();
  const capital = folded.charAt(0).toUpperCase() + folded.slice(1);
  return /[.!?…]$/.test(capital) ? capital : `${capital}.`;
}

/**
 * Cuts text at the last whole word that fits.
 * @param text The text, already on one line.
 * @param limit The most characters kept.
 * @returns The text, or its longest prefix of whole words within the limit.
 */
export function cutAtWord(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : text.slice(0, limit)).replace(/[\s,;:.-]+$/, '');
}

/**
 * Text a model writes that no step branches on, such as a note or a reason, cut at a word past its limit, so a long text never throws a good answer away.
 * @param limit The most characters kept.
 * @returns The schema.
 */
export function prose(limit: number) {
  return z
    .string()
    .min(1)
    .transform((text) => cutAtWord(text, limit) || text.slice(0, limit));
}

/** What must never reach a pull request, a comment or a card: HTML comments, run ids, internal paths, links to the trackers listed here and Edgar markers. A tracker key, and a link to a tracker the workspace mounts, depend on where the text goes, so the forge drops them where it is built, as the engine's `publicForge` does. */
const denied = [
  /<!--[\s\S]*?(-->|$)/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /(?<![\w.-])\/(srv|home|Users)\/\S*/g,
  /https?:\/\/(?:[\w-]+\.)*(?:linear\.app|atlassian\.net|asana\.com|trello\.com|clickup\.com|youtrack\.cloud)(?:\/\S*)?/gi,
  /edgar:\S*/gi,
];

/**
 * Drops what must never reach a pull request or a card: HTML comments, run ids, internal paths, links to the trackers listed in `denied` and Edgar markers. Drops instead of refusing, so a card title that carries such text still gets a pull request. A tracker key is left for the forge to drop, since the card's own tracker keeps it.
 * @param text The text.
 * @returns The text with each match removed, its lines kept.
 */
export function stripped(text: string): string {
  return denied.reduce((clean, pattern) => clean.replace(pattern, ''), text);
}

/**
 * Drops what must never reach a pull request, then folds whitespace to one line.
 * @param text The text.
 * @returns The text with each match removed, on one line.
 */
export function scrub(text: string): string {
  return stripped(text).replace(/\s+/g, ' ').trim();
}

/**
 * Puts text in an inline code span, where mentions, links and HTML do nothing.
 * @param text The text.
 * @returns The scrubbed text in backticks.
 */
export function code(text: string): string {
  return `\`${scrub(text).replaceAll('`', "'")}\``;
}

/**
 * Makes model text inert as markdown: keeps each code span the model wrote, where mentions, links and HTML do nothing, and outside them escapes markup characters and puts mentions in code spans.
 * @param text The text.
 * @returns The scrubbed, escaped text.
 */
export function plain(text: string): string {
  return scrub(text)
    .split(/(`[^`]+`)/)
    .map((part, index) => (index % 2 === 1 ? part : inert(part)))
    .join('');
}

/**
 * Escapes markup characters, backticks included, and puts mentions in code spans.
 * @param text Text outside any code span.
 * @returns The escaped text.
 */
function inert(text: string): string {
  return text
    .replace(/[\\`*_[\]<>#!|~]/g, (mark) => `\\${mark}`)
    .replace(/@[\w-]+/g, (mention) => `\`${mention}\``);
}

/**
 * Shortens model text for a question, cut at a word with an ellipsis.
 * @param text The text.
 * @param limit The most characters kept before the ellipsis.
 * @returns The text on one line, shortened when longer than the limit.
 */
function clip(text: string, limit: number): string {
  const folded = text.replace(/\s+/g, ' ').trim();
  return folded.length <= limit ? folded : `${cutAtWord(folded, limit)}…`;
}

/**
 * Links a pull request the way a card comment shows it.
 * @param repository The repository.
 * @param pull The pull request's number and URL.
 * @returns A markdown link reading repository#number.
 */
export function pullLink(
  repository: string,
  pull: { readonly number: number; readonly url: string },
): string {
  return `[${repository}#${pull.number}](${pull.url})`;
}

/** What Edgar's own checks ran on a change, as the run keeps it: verify's checks, how many the project lists, the base proof, the test written for the fault, whether the head is a push handed over with no check of Edgar run on it, as a review's fixes are, and how many pushes were handed over, since the checks of a push ran on what it changed, not on the whole change. */
export interface RanFacts {
  readonly verify: {
    readonly checks: readonly {
      readonly name: string;
      readonly verdict: string;
      readonly failsOnBase?: true | undefined;
      readonly baseLines?: string | undefined;
      readonly advisory?: true | undefined;
    }[];
  };
  readonly project: { readonly checks: readonly unknown[] };
  readonly proof: 'fails_on_base' | 'not_a_bug';
  readonly test: { readonly name: string } | null;
  readonly unchecked?: true;
  readonly handed?: number | undefined;
}

/** How Edgar says that its checks ran on a change and none proved it. */
export const unprovedText =
  'My checks ran on these edits, but none proves them: each one fails on the base commit too or is advisory.';

/**
 * Says why none of Edgar's own checks ran on a change its checks did run for: the project lists none, or none of them covers the paths it changes.
 * @param project The project, for its checks.
 * @returns The reason.
 */
export function noneRanWhy(project: { readonly checks: readonly unknown[] }): string {
  return project.checks.length === 0
    ? 'the project lists none'
    : "none of the project's checks covers the paths it changes";
}

/**
 * Says in one sentence what Edgar's own checks ran on a change, the one sentence the card comment, the pull request's body, the questions to a person and the verifier all read: each check that ran with its verdict, each that could not run apart, or why none ran, then the test written for the fault when it failed on the base commit.
 * @param facts What ran.
 * @returns The sentence, and whether any check ran on the change.
 */
export function ranOf(facts: RanFacts): {
  readonly text: string;
  readonly any: boolean;
  readonly onBase: string;
} {
  const ran = facts.verify.checks
    .filter((check) => check.verdict !== 'unavailable')
    .map(
      (check) =>
        `${plain(check.name)} ${check.verdict}${check.failsOnBase === true ? `, and ${failsOnBaseText}` : ''}${check.advisory === true ? `, ${advisoryText}` : ''}`,
    );
  const missed = facts.verify.checks
    .filter((check) => check.verdict === 'unavailable')
    .map((check) => `${plain(check.name)}${check.advisory === true ? `, ${advisoryText},` : ''}`);
  const couldNot = missed.length === 0 ? '' : `${missed.join('; ')} could not run`;
  const why =
    facts.unchecked === true
      ? 'the head was pushed with no check of mine run on it'
      : couldNot !== ''
        ? couldNot
        : noneRanWhy(facts.project);
  const what = facts.handed === undefined ? 'this change' : 'the latest push';
  const checks =
    ran.length === 0
      ? `No check of mine ran on ${what}: ${why}.`
      : `My checks ran on ${what}: ${ran.join('; ')}.${couldNot === '' ? '' : ` ${sentence(couldNot)}`}`;
  const fault =
    facts.proof === 'fails_on_base' && facts.test !== null
      ? ` The test written for the fault, ${plain(facts.test.name)}, failed on the base commit, as it must.`
      : '';
  return { text: `${checks}${fault}`, any: ran.length > 0, onBase: onBaseOf(facts) };
}

/**
 * Quotes the first lines each check failing on the base commit too fails with there, for the card comment and the pull request's body; no prompt reads it, since a check's output is not fenced here.
 * @param facts What ran.
 * @returns The sentence, or an empty text when no such check kept its lines.
 */
function onBaseOf(facts: RanFacts): string {
  const quoted = facts.verify.checks.flatMap((check) =>
    check.failsOnBase === true && check.baseLines !== undefined
      ? [`${plain(check.name)} prints ${check.baseLines}`]
      : [],
  );
  return quoted.length === 0 ? '' : `On the base commit, ${quoted.join('; ')}.`;
}

/**
 * The comment a card gets once its pull request is ready for review, never while it is a draft: what Edgar's checks ran, in the words the body and the verifier read, with the lines a check failing on the base commit too fails with there, then what CI said, naming the images it shows at the top, on behalf of whoever the card is a request of, by name and never by address, since a card comment cannot tag a chat user.
 * @param link The pull request's link.
 * @param ran What Edgar's checks ran, from `ranOf`.
 * @param ci What CI said: passed, shown on the pull request, unran when every CI check skipped, or none for a repository with no CI.
 * @param behalf The name of whoever the card is a request of, when the feeder named one.
 * @param images How many images the run kept, such as screenshots, which the pull request shows at the top.
 * @returns The comment.
 */
export function openedText(
  link: string,
  ran: { readonly text: string; readonly any: boolean; readonly onBase?: string },
  ci: 'passed' | 'shown' | 'none' | 'unran',
  behalf: string | undefined,
  images = 0,
): string {
  const after =
    ci === 'passed'
      ? 'CI passed.'
      : ci === 'shown'
        ? 'The pull request shows where its CI stands.'
        : ci === 'unran'
          ? 'No tests ran in CI: every check skipped.'
          : ran.any
            ? 'This repository has no CI.'
            : 'This repository has no CI, so nothing has tested it.';
  const shown = behalf?.split('@')[0]?.trim() ?? '';
  const forWhom = shown === '' ? '' : ` on behalf of ${shown}`;
  const shows =
    images === 0
      ? ''
      : ` It shows ${images} ${images === 1 ? 'image' : 'images'} of the change at the top.`;
  const onBase = ran.onBase === undefined || ran.onBase === '' ? '' : ` ${ran.onBase}`;
  return `I opened a pull request for this${forWhom}: ${link}. ${ran.text}${onBase} ${after}${shows} It needs a review and a merge.`;
}

/** One repository of a change across repositories as its card's comments list it: the repository, how it stands in a few words, such as its pull request's link, and what it changes there, when the plan says. */
export interface ChangeLine {
  readonly repository: string;
  readonly stands: string;
  readonly changes?: string | undefined;
}

/** A repository a change across repositories touches though its card does not name it, with the plan's reason. */
export interface AddedRepository {
  readonly repository: string;
  readonly because: string;
}

/**
 * Lists the repositories of a change across repositories, one line each, with how each stands and a short phrase of what it changes.
 * @param lines The repositories.
 * @returns The lines.
 */
function changeList(lines: readonly ChangeLine[]): string[] {
  return lines.map((line) => {
    const changes = line.changes === undefined ? '' : `: ${sentence(cutAtWord(line.changes, 200))}`;
    return `- ${line.repository}: ${line.stands}${changes}`;
  });
}

/**
 * The comment a card gets once every repository of its change across repositories opened its pull request or ended declined or covered, in place of each part's own: every repository with its pull request and what it changes, each repository the card did not name with the plan's reason, then what checked the change of the run that planned it, as `openedText` says.
 * @param lines The repositories, the run's own first.
 * @param added The repositories the card does not name.
 * @param apart The repositories whose pull requests are ready on their own, which the run cannot mark ready.
 * @param ran What Edgar's checks ran in the run's own repository, from `ranOf`.
 * @param ci What CI said there.
 * @param behalf The name of whoever the card is a request of.
 * @returns The comment.
 */
export function changeOpenedText(
  lines: readonly ChangeLine[],
  added: readonly AddedRepository[],
  apart: readonly string[],
  ran: { readonly text: string; readonly any: boolean; readonly onBase?: string },
  ci: 'passed' | 'shown' | 'none' | 'unran',
  behalf: string | undefined,
): string {
  const own = lines[0]?.repository ?? 'this repository';
  const shown = behalf?.split('@')[0]?.trim() ?? '';
  const forWhom = shown === '' ? '' : ` on behalf of ${shown}`;
  const after =
    ci === 'passed'
      ? 'CI passed.'
      : ci === 'shown'
        ? 'Its pull request shows where its CI stands.'
        : ci === 'unran'
          ? 'No tests ran in its CI: every check skipped.'
          : 'It has no CI.';
  return [
    `This change spans ${lines.length} repositories. I opened its pull requests${forWhom}:`,
    ...changeList(lines),
    ...added.map(
      (repository) =>
        `The card does not name ${repository.repository}. I added it because the change needs it there: ${sentence(cutAtWord(repository.because, 300))}`,
    ),
    ...apart.map((repository) => `${repository}'s pull request is ready on its own.`),
    `In ${own}: ${ran.text}${ran.onBase === undefined || ran.onBase === '' ? '' : ` ${ran.onBase}`} ${after}`,
    'They need a review, and they should be merged together, so no repository gets only part of the change.',
  ].join('\n');
}

/** A repository of a change across repositories that stopped: its repository, whether it failed or its pull request closed without a merge, why, and what a person can do. */
export interface StoppedRepository {
  readonly repository: string;
  readonly ending: 'failed' | 'closed';
  readonly reason: string;
  readonly fix?: string | undefined;
}

/**
 * The comment a card gets when a repository of its change across repositories failed or its pull request closed without a merge, in place of any review: how every repository stands, then for each that stopped why, what fixes it, and to retry its part from its page, and that the change is announced once it is complete.
 * @param lines The repositories, the run's own first.
 * @param stopped The repositories that stopped.
 * @returns The comment.
 */
export function changeStoppedText(
  lines: readonly ChangeLine[],
  stopped: readonly StoppedRepository[],
): string {
  return [
    'This change is not complete, so I have not asked for a review. How each repository stands:',
    ...changeList(lines),
    ...stopped.map((part) => {
      const how =
        part.ending === 'failed'
          ? 'failed'
          : 'stopped because its pull request was closed without a merge';
      const fix = part.fix === undefined ? '' : ` ${sentence(cutAtWord(part.fix, 400))}`;
      return `The ${part.repository} part ${how}: ${sentence(cutAtWord(part.reason, 600))}${fix} Then retry the ${part.repository} part from its page.`;
    }),
    'Once every repository has its pull request, I will say so here and ask for the review.',
  ].join('\n');
}

/**
 * The comment a card gets once every pull request of its change across repositories merged, in place of each one's own.
 * @param lines The repositories, the run's own first, each with its pull request.
 * @returns The comment.
 */
export function changeMergedText(lines: readonly ChangeLine[]): string {
  return [
    'Every pull request of this change is merged:',
    ...lines.map((line) => `- ${line.repository}: ${line.stands}`),
  ].join('\n');
}

/**
 * The lines the ending comment of the run that planned a change across repositories adds when it ends without its change merged while another repository still has an open pull request: every other repository's pull request with how it stands, left as it is, and not to be merged alone.
 * @param pulls The other repositories that opened a pull request, each with its link and how it stands.
 * @returns The lines, after a blank line.
 */
export function partsLeftText(pulls: readonly ChangeLine[]): string {
  const lines = pulls.map((line) => `- ${line.repository}: ${line.stands}`);
  return `\n\nThe other repositories of this change keep their pull requests as they are. Do not merge them alone:\n${lines.join('\n')}`;
}

/** What a hold says of a pull request kept a draft, so nobody reads it as asking for a review. */
const notReady = 'It is a draft, not ready for review.';

/**
 * The comment a card gets when CI stopped its pull request, which stays a draft.
 * @param link The pull request's link.
 * @param stopped Why CI stopped, and the failing checks.
 * @param ran What Edgar's checks ran, from `ranOf`, which a repository with no CI rests on.
 * @returns The comment.
 */
export function ciStoppedText(
  link: string,
  stopped: {
    readonly reason: 'real_failures' | 'unverified' | 'unproved' | 'timed_out';
    readonly checks: readonly string[];
  },
  ran: string,
): string {
  if (stopped.reason === 'unverified')
    return `I left my pull request ${link} as a draft: this repository has no CI, so nothing has tested it. ${ran} ${notReady}`;
  if (stopped.reason === 'unproved')
    return `I left my pull request ${link} as a draft: my checks proved nothing about it, since each one that ran fails on the base commit too or is advisory, or none ran while its CI fails only where the base commit fails too. ${ran} ${notReady}`;
  if (stopped.reason === 'timed_out')
    return `I left my pull request ${link} as a draft: its CI did not finish within the time this workspace allows${stopped.checks.length === 0 ? '' : ` (still waiting on ${stopped.checks.join(', ')})`}. ${notReady}`;
  return `CI failed on my pull request ${link}: ${stopped.checks.join(', ')}. It stays a draft until those checks pass.`;
}

/**
 * The comment a card gets when the verifier held the change, so its pull request stays a draft for a person to decide on: the only words about a draft, which say it is not ready for review.
 * @param link The pull request's link.
 * @param riskReason The verifier's reason for the risk.
 * @param question What the verifier said a person must judge, when it said.
 * @param how Whether it opened as a draft, stays one after a push a revision handed over, or stays ready on a forge that cannot turn it back.
 * @returns The comment, one line.
 */
export function heldText(
  link: string,
  riskReason: string,
  question: string | undefined,
  how: 'opened' | 'kept' | 'ready',
): string {
  const because = heldBecause(riskReason, question);
  switch (how) {
    case 'opened':
      return `I opened my pull request ${link} as a draft ${because} ${notReady}`;
    case 'kept':
      return `My pull request ${link} stays a draft after the latest push ${because} ${notReady}`;
    case 'ready':
      return `My pull request ${link} should be a draft ${because} This forge cannot turn it back into one, so it stays ready for review.`;
    default:
      how satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * The comment a card gets when Edgar's fresh decision on a new head changed a draft or ready a person had set on an earlier one.
 * @param link The pull request's link.
 * @param person What the person had left the pull request as.
 * @returns The comment, one line.
 */
export function overrodeText(link: string, person: 'draft' | 'ready'): string {
  return person === 'draft'
    ? `A person had made my pull request ${link} a draft. A new push reached it since, and I decided again on that push: it is ready for review now.`
    : `A person had marked my pull request ${link} ready for review. A new push reached it since, and I decided again on that push: it is a draft again until a person checks it.`;
}

/**
 * The comment a card gets when the pull request limit kept its run waiting past its deadline.
 * @param counts The pull requests opened in the last hour and day.
 * @returns The comment.
 */
export function pullsLimitedText(counts: { readonly hour: number; readonly day: number }): string {
  return `I did not open a pull request: this workspace already opened as many as its limits allow (${counts.hour} in the last hour, ${counts.day} in the last day), and my time ran out while I waited. Retry the run from its page to try again.`;
}

/**
 * The comment a card gets when its pull request was merged or closed.
 * @param link The pull request's link.
 * @param state What the forge said.
 * @returns The comment.
 */
export function closedText(link: string, state: 'merged' | 'closed'): string {
  return state === 'merged'
    ? `Merged in ${link}.`
    : `The pull request ${link} was closed without a merge, so I stopped here.`;
}

/**
 * The comment a card gets once for each ending of another member of its change across repositories heard while its pull request waits for its merge, saying what Edgar did with the pull request.
 * @param ended The member's project, ending and reason.
 * @param done What Edgar did with the pull request, as a clause.
 * @returns The comment.
 */
export function partEndedText(
  ended: { readonly project: string; readonly ending: string; readonly reason: string },
  done: string,
): string {
  const why = cutAtWord(ended.reason, 600);
  return `Another part of this change, in ${ended.project}, ended ${ended.ending} without a pull request: ${sentence(why)} ${sentence(done)} Check whether this change is still needed before you merge it, or close it.`;
}

/**
 * The comment a card gets once its merged fix runs on every fleet of an environment.
 * @param environment The environment.
 * @param fleets The fleets, each with when it got the build.
 * @returns The comment.
 */
export function liveText(
  environment: string,
  fleets: readonly { readonly deployedAt: string }[],
): string {
  const last = Math.max(...fleets.map((fleet) => Date.parse(fleet.deployedAt)));
  const since = new Date(last).toISOString().slice(0, 16).replace('T', ' ');
  return `This fix now runs in ${environment}. Every fleet runs a build with it, the last one since ${since} UTC.`;
}

/**
 * The comment a card gets when its merged fix still does not run after the wait its project names.
 * @param environment The environment.
 * @param days The days waited.
 * @returns The comment.
 */
export function overdueText(environment: string, days: number): string {
  return `This was merged ${days} days ago, but ${environment} still does not run a build with it. Please check the deploy.`;
}

/**
 * The comment a card gets when Edgar declines it, with the agent's reason.
 * @param step Which agent declined: triage, or the planner after reading the code.
 * @param reason The reason.
 * @returns The comment.
 */
export function declinedText(step: 'triage' | 'plan', reason: string): string {
  const lead =
    step === 'triage'
      ? "I won't change any code for this card."
      : "I looked into this and won't change any code.";
  return `${lead} ${sentence(reason)}`;
}

/**
 * The comment a card gets when another open run already changes the same lines, so this run pushes nothing; the other run's card is named by its title, then its key and link as the engine's `namedCard` gave them, each when it may be shown, kept whole since the comment goes to a card and never to a pull request.
 * @param other The other run's card title, key and link, and its pull request address, when it has one.
 * @returns The comment.
 */
export function coveredText(other: {
  readonly title: string;
  readonly key?: string;
  readonly url?: string;
  readonly pull?: string;
}): string {
  const { title, key, url, pull } = other;
  const named = [key, url].filter((part) => part !== undefined);
  const card = named.length === 0 ? '' : ` (${named.join(', ')})`;
  const where =
    pull === undefined ? 'Its pull request is not open yet.' : `Its pull request is ${pull}.`;
  return `I stopped before pushing anything: the run for "${plain(title)}"${card} already changes the same lines of the same files, so a second pull request would only repeat it. ${where} Once it merges, start a new run from this card if anything is left to do.`;
}

/**
 * The comment a card gets when an open pull request of the run's repository, whoever opened it, already makes the same change, so this run pushes nothing.
 * @param pull The open pull request's title and link.
 * @returns The comment.
 */
export function openCoveredText(pull: { readonly title: string; readonly url?: string }): string {
  return `I stopped before pushing anything: the open pull request ${pull.url ?? ''} ("${plain(pull.title)}") already makes the same change to the same lines, so a second pull request would only repeat it. Once it merges or closes, start a new run from this card if anything is left to do.`;
}

/**
 * The comment a card gets when a pull request merged since the run's base, or closed without merging lately, already makes the same change, so this run pushes nothing: merged names it, closed names it and who closed it, and says that a reply naming it asks for the change again.
 * @param pull The pull request.
 * @returns The comment.
 */
export function landedText(pull: LandedPull): string {
  const title = plain(pull.title);
  if (pull.state === 'merged')
    return `I stopped before pushing anything: this change is already merged in ${pull.url} ("${title}"), so a new pull request would only repeat it. If anything is left to do, ask again on this card and say what.`;
  const by = pull.closedBy === undefined ? '' : ` by \`${pull.closedBy}\``;
  return `I stopped before pushing anything: the same change was closed without merging${by} in ${pull.url} ("${title}"). If it is still needed, reply on this card naming that pull request, by its link or its number, and say why, and I will open it again.`;
}

/**
 * The comment a card gets when the planner declines after a person decided: nothing changes, by their decision.
 * @param reason The planner's reason.
 * @returns The comment.
 */
export function settledText(reason: string): string {
  return `Nothing to change, as a person decided. ${sentence(reason)}`;
}

/**
 * The comment a card gets when it asked only for a review of a pull request, and Edgar asked for that review on it.
 * @param link The pull request's link.
 * @returns The comment.
 */
export function reviewAskedText(link: string): string {
  return `I asked for a review of ${link}. The review and any questions about it will be on the pull request, and only its author can approve the changes it suggests.`;
}

/**
 * The comment a card gets when its finding is moved to another project of the workspace.
 * @param project The project.
 * @param reason Triage's reason.
 * @returns The comment.
 */
export function movedText(project: string, reason: string): string {
  return `I moved this to ${project}, where a new run works on it. ${sentence(reason)}`;
}

/**
 * The comment a card gets when the plan still turned out wrong after the run planned again as often as it may.
 * @param reason The implementer's last reason.
 * @returns The comment.
 */
export function planRejectedText(reason: string): string {
  return `I stopped because my plan still turned out wrong after I planned the change again twice. ${sentence(reason)}`;
}

/** The most characters a comment on the card about failed checks holds, as a recorded question did. */
const longestComment = 2000;

/**
 * Keeps the last whole lines of a text that fit, or the end of its last line when even that one does not.
 * @param text The text.
 * @param room The most characters kept.
 * @returns The end of the text.
 */
function lastLines(text: string, room: number): string {
  const kept: string[] = [];
  let used = 0;
  for (const line of text.split('\n').toReversed()) {
    if (used + line.length + 1 > room) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  return kept.length > 0 ? kept.join('\n') : text.slice(-room);
}

/**
 * The comment a card gets when the implementer's refusals ran out, after the same refusal twice in a row or as many refusals as `max_attempts` allows, and the run ends declined, followed by the end of each failed check's output, as much as the comment's limit holds.
 * @param refusal The refusal's sentence, from the error catalog.
 * @param outputs The end of each failed check's output, when checks refused the change.
 * @param attempts The attempts spent when the limit ended it, or undefined for a repeat.
 * @returns The comment.
 */
export function refusedText(
  refusal: string,
  outputs: readonly { readonly check: string; readonly tail: string }[] = [],
  attempts?: number,
): string {
  const opening =
    attempts === undefined
      ? 'my change failed the same way twice in a row.'
      : `I tried ${attempts} times, the most this workspace allows, and my change still fails.`;
  let text = `I stopped without a pull request: ${opening} ${sentence(clip(refusal, 140))}`;
  for (const output of outputs) {
    const head = `\n\nThe last lines of ${output.check}:\n\`\`\`\n`;
    const room = longestComment - text.length - head.length - 4;
    if (room < 1) break;
    text += `${head}${lastLines(output.tail, room)}\n\`\`\``;
  }
  return text;
}

/**
 * The comment a card gets when the review loop still stopped short of clean after the run planned the change again as often as it may, and the run ends declined: why, each finding still upheld, the files of the edits not pushed, and what a person can do next.
 * @param reason Why the loop stopped.
 * @param stop The findings still upheld and the files the edits change.
 * @returns The comment.
 */
export function blockedText(reason: string, stop: ReviewStop): string {
  const next =
    'To go on, fix what is listed by hand, or say on this card how to settle it and start a new run.';
  return [
    `I stopped without a pull request after planning the change again twice, the most a run may. ${sentence(clip(reason, 600))}`,
    reviewStopText(stop),
    next,
  ].join('\n\n');
}

/** What a review stop leaves behind: each finding the review still upholds, with the file it is about, and the files the edits change, which were not pushed. */
interface ReviewStop {
  readonly upheld: readonly { readonly summary: string; readonly path: string }[];
  readonly files: readonly string[];
}

/** The most findings and files an ending names one by one; the rest are counted. */
const stopNamed = 10;

/**
 * Names the first items of a list one by one, and counts the rest.
 * @param items The items.
 * @param noun What the rest are, in the plural.
 * @returns The items as shown.
 */
function firstOf(items: readonly string[], noun: string): string[] {
  const rest = items.length - stopNamed;
  return [...items.slice(0, stopNamed), ...(rest > 0 ? [`${rest} more ${noun}`] : [])];
}

/**
 * What an ending a review stopped says after why and before what a person can do next: each finding the review still upholds on its own plain line, and that the edits were not pushed, with the files they change; it never names a step.
 * @param stop The findings still upheld, none when the review could not read the change, and the files the edits change.
 * @returns The paragraphs.
 */
export function reviewStopText(stop: ReviewStop): string {
  const lines = stop.upheld.map(
    (finding) => `${clip(plain(finding.summary), 200).replace(/[.!?]+$/, '')} (${finding.path})`,
  );
  const findings =
    lines.length === 0
      ? []
      : [
          ['Each finding my review still upholds:', ...firstOf(lines, 'findings')]
            .map((line, index) => (index === 0 ? line : `- ${line}`))
            .join('\n'),
        ];
  const files = firstOf(stop.files, 'files');
  const edits =
    files.length === 0
      ? 'I pushed nothing.'
      : `I did not push my edits, which change ${listed(files)}.`;
  return [...findings, edits].join('\n\n');
}

/**
 * What a card's ending says of the real defects the review found in code the change neither touches nor calls, which the run did not fix: each on its own plain line, with the file it is about.
 * @param found The real defects outside the change.
 * @returns The paragraph, or nothing when there are none.
 */
export function outsideText(
  found: readonly { readonly summary: string; readonly path: string }[],
): string[] {
  if (found.length === 0) return [];
  const lines = found.map(
    (finding) => `${clip(plain(finding.summary), 200).replace(/[.!?]+$/, '')} (${finding.path})`,
  );
  const lead =
    found.length === 1
      ? 'My review also found a real defect outside this change, in code it neither touches nor calls. I did not fix it here:'
      : `My review also found ${found.length} real defects outside this change, in code it neither touches nor calls. I did not fix them here:`;
  return [[lead, ...firstOf(lines, 'defects').map((line) => `- ${line}`)].join('\n')];
}

/**
 * Joins names as a sentence lists them: a, b and c.
 * @param names The names, never empty.
 * @returns The list.
 */
function listed(names: readonly string[]): string {
  const last = names.at(-1) ?? '';
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * Says why the verifier held a change, and what a person reviewing it should check, to follow "as a draft", or what a reviewer must check when the hold asks only for proof.
 * @param riskReason The verifier's reason for the risk.
 * @param question What the verifier said a person must judge, when it said.
 * @returns The words, from "because" on.
 */
export function heldBecause(riskReason: string, question: string | undefined): string {
  const reason = plain(clip(riskReason, 300))
    .trim()
    .replace(/[.!?]+$/, '');
  const lower = /^[A-Z][a-z]/.test(reason)
    ? reason.charAt(0).toLowerCase() + reason.slice(1)
    : reason;
  const check =
    question === undefined
      ? ''
      : ` What to check: ${sentence(plain(question)).replace(/[.!]$/, '?')}`;
  return `because ${lower}.${check}`;
}

/**
 * The comment a question is posted as on the card: the question, its answers in words, and how a reply answers it, as the comment intake reads a reply: a team member's comment on the card while the run waits, whose first line names one of the answers and whose next lines are an instruction.
 * @param prompt The question, as the web app shows it.
 * @param options The answers its wait accepts; none means any text answers it.
 * @returns The comment.
 */
export function questionComment(prompt: string, options: readonly QuestionOption[]): string {
  if (options.length === 0) return `${prompt}\n\nReply to this card with your answer.`;
  return [
    prompt,
    '',
    'Reply to this card with one of these answers as the first line of your comment, and anything I should do differently on the lines after it:',
    ...options.map((option) => `- ${option.label}`),
  ].join('\n');
}

/**
 * The comment that says what Edgar decided where it once asked a person, and why, with markup and mentions made plain, since a reason can quote an agent or a scanner, so the card shows the choice and nobody is asked.
 * @param label The option Edgar took, in words.
 * @param because Why, in one sentence.
 * @returns The comment.
 */
export function decidedComment(label: string, because: string): string {
  return `I decided: ${plain(label)}. ${sentence(clip(plain(because), 600))}`;
}

/** The card a notice is about: its tracker id, web address and title. */
export type NoticeItem = Pick<RunInput['item'], 'upstreamId' | 'key' | 'url' | 'title'>;

/**
 * The question a change the verifier held parks with, before any branch or pull request.
 * @param riskReason The verifier's reason for the risk.
 * @param question The question the verifier wrote for a person, when it held the change itself.
 * @returns The question, with where to answer, and its brief: the verifier's own question when it fits, else the risk.
 */
export function holdQuestion(riskReason: string, question?: string): Asking {
  const asked =
    question === undefined ? '' : ` ${sentence(clip(question, 240)).replace(/[.!]$/, '?')}`;
  const choice = 'Should I open the pull request anyway, or stop?';
  const opening = 'Before opening a pull request, I found a risk a person should judge';
  const risk = briefOf(choice, `${opening}: ${riskReason}`, opening);
  return {
    prompt: `${opening}. ${sentence(clip(riskReason, 160))}${asked} ${choice} ${answerWhere}`,
    brief: question === undefined ? risk : ownBrief(question, risk),
  };
}

/**
 * Says how many files show the change.
 * @param count How many.
 * @returns The words.
 */
export function filesText(count: number): string {
  if (count === 0) return 'no file';
  return count === 1 ? '1 file that shows the change' : `${count} files that show the change`;
}

/**
 * Adds to a question what the run collected that a person should look at, and what it could not collect.
 * @param asking The question.
 * @param evidence What the evidence providers gave.
 * @returns The question.
 */
export function withEvidence(asking: Asking, evidence: readonly EvidenceEntry[] = []): Asking {
  const count = evidence.reduce(
    (files, entry) => files + ('files' in entry ? entry.files.length : 0),
    0,
  );
  const missing = evidence.flatMap((entry) => ('failure' in entry ? [entry.mount] : []));
  const said = [
    ...(count === 0 ? [] : [`The run's page has ${filesText(count)}.`]),
    ...(missing.length === 0
      ? []
      : [`The evidence from ${clip(missing.join(', '), 200)} could not be collected.`]),
  ];
  return said.length === 0 ? asking : { ...asking, prompt: added(asking.prompt, said.join(' ')) };
}

/**
 * The question a run waits on before a stage its project asks a person to approve first.
 * @param stage The stage, such as implement.
 * @returns The question, with where to answer, and its brief.
 */
export function approveQuestion(stage: string): Asking {
  const opening = `This project asks a person to approve before I start the ${stage} stage.`;
  const choice = 'Should I go on, or stop?';
  return { prompt: `${opening} ${choice} ${answerWhere}`, brief: briefOf(choice, opening) };
}

/** Triage's reason on a run whose project turns triage off: every card is worked. */
export const triageOffReason =
  'Triage is turned off for this project, so Edgar works every card it is given.';

/**
 * The question a change waits on when its project asks a person to approve before Edgar pushes a branch or opens a pull request, saying what Edgar's own checks ran in the words of `ranOf`.
 * @param ran What Edgar's checks ran, from `ranOf`.
 * @returns The question.
 */
export function approvalQuestion(ran: string): Asking {
  return {
    prompt: `My change is ready and the review is done. ${ran} This project asks a person to approve before I push a branch or open a pull request. Should I open the pull request, or stop? ${answerWhere}`,
    brief: briefOf(
      'Should I open the pull request, or stop?',
      'My change is ready, and this project asks a person to approve before I open a pull request',
    ),
  };
}

/**
 * The question a held draft asks, or its one reminder: its link, that it is a draft and not ready for review, each check only a person can run, then each finding review left open for a person to look at, and the answers, closing it only where the forge can; any other reply revises it.
 * @param link The pull request's link.
 * @param holds Each check a person must run, and each finding review left open.
 * @param asked Whether this is the reminder, and whether the forge can close the pull request.
 * @returns The question, and the comment that words it on the card.
 */
export function heldQuestion(
  link: string,
  holds: { readonly checks: readonly string[]; readonly open: readonly string[] },
  asked: { readonly reminder: boolean; readonly closable: boolean },
): Asking & { readonly comment: string } {
  const { reminder, closable } = asked;
  const opening = reminder
    ? `A reminder: my pull request ${link} is still a draft, not ready for review.`
    : `My pull request ${link} is a draft, not ready for review.`;
  const listed = (heading: string, lines: readonly string[]) =>
    lines.length === 0 ? [] : [heading, ...lines.map((line) => `- ${line}`)];
  const prompt = [
    opening,
    ...listed('It waits on checks only a person can run:', holds.checks),
    ...listed('Findings my review left open, for a person to look at:', holds.open),
    closable
      ? 'Once a person checked these, should I mark it ready, or close it?'
      : 'Once a person checked these, should I mark it ready?',
  ].join('\n');
  const comment = [
    prompt,
    '',
    'Reply with one of these answers as the first line of your comment:',
    '- Checked, mark it ready',
    ...(closable ? ['- Close the pull request'] : []),
    '',
    'Any other reply here or on the pull request is an instruction, and I revise the pull request with it.',
  ].join('\n');
  const brief = briefOf(
    closable ? 'Should I mark it ready, or close it?' : 'Should I mark it ready?',
    `My pull request ${link} is a draft`,
  );
  return { prompt, brief, comment };
}

/** What the reviser said it did with a comment, as the thread reply lists it. */
export interface RevisedSaid {
  readonly done: readonly { readonly change: string }[];
  readonly answered: readonly { readonly answer: string }[];
  readonly refused: readonly { readonly reason: string; readonly point?: string }[];
  readonly noticed: readonly { readonly what: string; readonly where: string }[];
  readonly left?: readonly LeftPoint[];
}

/** A point the reviser left to Edgar, as what it asks Edgar to do: mark ready or back to a draft, ask for a review, run the checks again, or move the card to a stage. */
type LeftPoint =
  | { readonly action: 'ready' | 'draft' | 'review' | 'checks' }
  | { readonly action: 'card'; readonly stage: string };

/**
 * What Edgar does for a point left to it, and when, as the reply says it.
 * @param point The point.
 * @returns The line.
 */
function leftLine(point: LeftPoint): string {
  switch (point.action) {
    case 'ready':
      return 'Mark it ready for review, unless a check fails or my review still upholds a finding';
    case 'draft':
      return 'Turn it back into a draft';
    case 'review':
      return 'Ask for a review once it is ready for review';
    case 'checks':
      return 'Run its checks again';
    case 'card':
      return `Move the card to ${point.stage}`;
    default:
      point satisfies never;
      throw new Error('unreachable');
  }
}

/** What happened to the reviser's edits: pushed to the pull request, with what the verifier held for a person to check, how the pull request stands after the push, and why none of Edgar's own checks ran on the edits when none did, or that those that ran proved nothing; nothing to push; held back by failing checks, with those that fail on the base commit too apart; or held back for another reason, such as a protected path or a broken check environment. */
export type RevisedOutcome =
  | {
      readonly kind: 'pushed';
      readonly link: string;
      readonly held: HeldFor;
      readonly standing: PullStanding;
      readonly noneRan?: string;
      readonly unproved?: true;
    }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'asked'; readonly question: string }
  | {
      readonly kind: 'failed';
      readonly checks: readonly string[];
      readonly onBase: readonly string[];
    }
  | { readonly kind: 'refused'; readonly reason: string };

/** Why a pushed revision is held for a person, by where the hold came from: what the review still upholds, what the verifier said no check proved, and the checks only a person can run, which a hold from before them lacks. */
export interface HeldFor {
  readonly upheld: readonly string[];
  readonly untested: readonly string[];
  readonly stopped: boolean;
  readonly personChecks?: readonly string[];
}

/**
 * Says why a pushed revision is held, each in the words of where its hold came from: the review's upheld findings are never called unproven, the verifier's list is never called upheld, and the checks only a person can run are named as such.
 * @param held What the review upholds and what the verifier held.
 * @returns The sentences, none when nothing holds it.
 */
function heldSentences(held: HeldFor): string[] {
  const list = (lines: readonly string[]) => lines.map(withoutStop).join('; ');
  const upheld =
    held.upheld.length > 0
      ? [
          `It is held for a person to check before the merge, since my review still upholds: ${list(held.upheld)}.`,
        ]
      : held.stopped
        ? [
            'It is held for a person to check before the merge, since my review stopped short of clean.',
          ]
        : [];
  const checks = held.personChecks ?? [];
  const person =
    checks.length === 0
      ? []
      : [`It is held for a person to run what my session cannot: ${list(checks)}.`];
  if (held.untested.length === 0) return [...upheld, ...person];
  const verifier =
    upheld.length === 0
      ? 'My verifier held it for a person to check before the merge'
      : 'My verifier also held it';
  return [...upheld, ...person, `${verifier}, since nothing proved this: ${list(held.untested)}.`];
}

/** What a pushed revision's reply says of a pull request that is a draft: when it can become ready; the checks are CI's, or Edgar's own in a repository with none. */
const stillDraft =
  'The pull request stays a draft until the checks on that commit pass and I decide again on it.';

/** What a pushed revision's reply says when how the pull request stands could not be read: only when it is decided again. */
const decidesAgain = 'I decide again once the checks on that commit pass.';

/** What a pushed revision's reply says of a pull request that is ready: when it is decided again. */
const decidedAgain =
  "I decide again once the checks on that commit pass, and turn the pull request back into a draft if it needs a person's check.";

/** How a pull request stands just after a revision pushed to it: a draft, ready, or unknown when the forge could not say. */
export type PullStanding = 'draft' | 'ready' | 'unknown';

/** What a pushed revision's reply says for each way the pull request can stand. */
const standingText = {
  draft: stillDraft,
  ready: decidedAgain,
  unknown: decidesAgain,
} as const satisfies Record<PullStanding, string>;

/**
 * The first line of a revise run's reply: what happened to the edits, and, once pushed, that no check of Edgar's ran on them when none did, and that the pull request is decided again only once the checks pass on the pushed commit.
 * @param outcome What happened to the edits.
 * @returns The line.
 */
function revisedHead(outcome: RevisedOutcome): string {
  switch (outcome.kind) {
    case 'pushed':
      return [
        `I pushed the change to ${outcome.link}.`,
        ...(outcome.noneRan === undefined
          ? []
          : [`No check of mine ran on these edits: ${outcome.noneRan}.`]),
        ...(outcome.unproved === true ? [unprovedText] : []),
        ...heldSentences(outcome.held),
        standingText[outcome.standing],
      ].join(' ');
    case 'unchanged':
      return 'I made no change to the code.';
    case 'asked':
      return `I did not push my edits: I still had a question: ${sentence(outcome.question)}`;
    case 'failed':
      return `I made the change but did not push it, because these checks did not pass: ${outcome.checks.join(', ')}.${outcome.onBase.length === 0 ? '' : ` ${outcome.onBase.join(', ')} also fail on the base commit, so they did not count against it.`}`;
    case 'refused':
      return `I did not push my edits: ${sentence(outcome.reason)}`;
    default:
      outcome satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * A line without its closing stop, so it reads inside a longer sentence.
 * @param line The line.
 * @returns The line without a trailing stop.
 */
function withoutStop(line: string): string {
  return line.trim().replace(/[.!?]+$/, '');
}

/**
 * The points a revise reply lists as not done: each the reviser refused, named by its point when it gave one, then, when nothing was pushed, each change it made, since none of them reached the pull request, and, when the edits were held back or a question is open, each point left to Edgar, since nothing was handed on.
 * @param said The reviser's lists.
 * @param outcome What happened to the edits.
 * @returns One line each.
 */
function notDoneLines(said: RevisedSaid, outcome: RevisedOutcome): string[] {
  const pushed = outcome.kind === 'pushed';
  const refused = said.refused.map((entry) =>
    entry.point === undefined ? entry.reason : `${withoutStop(entry.point)}: ${entry.reason}`,
  );
  if (pushed) return refused;
  const left =
    outcome.kind === 'unchanged'
      ? []
      : (said.left ?? []).map((entry) => `${withoutStop(leftLine(entry))}, since nothing went on`);
  return [
    ...said.done.map((entry) => `${withoutStop(entry.change)}, not pushed`),
    ...refused,
    ...left,
  ];
}

/**
 * The reply a revise run posts in the comment's thread: what happened to the edits, then each list the reviser gave, with what it left to Edgar, such as marking the pull request ready, apart from what it did not do.
 * @param said The reviser's lists.
 * @param outcome What happened to the edits.
 * @returns The reply.
 */
export function revisedText(said: RevisedSaid, outcome: RevisedOutcome): string {
  const pushed = outcome.kind === 'pushed';
  const list = (title: string, lines: readonly string[]) =>
    lines.length === 0 ? [] : ['', title, ...lines.map((line) => `- ${sentence(line)}`)];
  return [
    revisedHead(outcome),
    ...list('Done:', pushed ? said.done.map((entry) => entry.change) : []),
    ...list(
      'Answers:',
      said.answered.map((entry) => entry.answer),
    ),
    ...list('Not done:', notDoneLines(said, outcome)),
    ...list(
      'When I decide again on the pull request, once its checks pass, I will:',
      outcome.kind === 'pushed' || outcome.kind === 'unchanged'
        ? (said.left ?? []).map(leftLine)
        : [],
    ),
    ...list(
      'I noticed these and left them alone:',
      said.noticed.map((entry) => `${entry.what} (${entry.where})`),
    ),
  ].join('\n');
}

/**
 * The reply an answer run posts in the comment's thread.
 * @param said The answerer's answer, what it read, and whether that settles it.
 * @returns The reply.
 */
export function answerText(said: {
  readonly answer: string;
  readonly sources: readonly string[];
  readonly sure: boolean;
}): string {
  return [
    said.answer.trim(),
    ...(said.sources.length === 0 ? [] : ['', `What I read: ${said.sources.join(', ')}.`]),
    ...(said.sure ? [] : ['', "I'm not sure of this, so check it before you rely on it."]),
  ].join('\n');
}

/**
 * The card as a notice names it: by its short key, such as ENG-412, when the feeder gave one, and by its title alone otherwise, since a tracker's own id, such as a UUID, means nothing to a reader; the card's source is not in the run input, so it is left out here, and delivery names it, with the card filed for a finding, from the run's settings.
 * @param item The card.
 * @returns The notice's card.
 */
function cardOf(item: NoticeItem): NoticeCard {
  return { id: item.key, url: item.url, title: item.title, source: undefined };
}

/**
 * The Slack notice that a pull request is ready for review, on behalf of whoever the card is a request of, when the feeder named one.
 * @param input The run input.
 * @param plan The plan, for the kind of change, the title and the risk.
 * @param pull The ready pull request.
 * @param notices The project's notices whose paths the change touches.
 * @returns The notice, which says the pull request is ready, never a draft.
 */
export function pullsReady(
  input: RunInput,
  plan: Plan,
  pull: NoticePull,
  notices: readonly string[],
): Extract<QueuedNotice, { readonly kind: 'pulls_ready' }> {
  return {
    draft: false,
    kind: 'pulls_ready',
    card: cardOf(input.item),
    change: changes[plan.type],
    summary: pull.title,
    source: undefined,
    behalf: behalfOf(input),
    pulls: [pull],
    risk: { level: levels[plan.risk], reasons: [plan.riskReason], notices: [...notices] },
  };
}

/** What a requested review's done notice says when it applied every finding, as earlier versions said. */
export const performedText = 'Performed the requested review and fixes.';

/**
 * A revision's review notice summary: that the changes asked for in review were applied, never that Edgar performed a review someone requested, since a revision acts on a person's review; or, when any point was not done, that only part was, with each point not done and its reason, so a point left undone is never folded into the changes applied; then why the push is held for a person, in the words of where the hold came from.
 * @param notDone Each point not done, with its reason.
 * @param held What the review still upholds and what the verifier held; empty lists when nothing holds the push.
 * @returns The summary.
 */
export function reviewDoneSummary(notDone: readonly string[], held: HeldFor): string {
  const done =
    notDone.length === 0
      ? 'Applied the changes asked for in review.'
      : `Applied part of the changes asked for in review. Not done: ${notDone.map(sentence).join(' ')}`;
  return [done, ...heldSentences(held)].join(' ');
}

/** What a run judged of a change it made: the plan's kind of change, and the latest risk and its reason. */
export interface Judged {
  readonly type: Plan['type'];
  readonly risk: Plan['risk'];
  readonly riskReason: string;
}

/**
 * The Slack notice that a review of a pull request was acted on and the change pushed, as earlier versions said, on behalf of whoever the card is a request of, with the kind of change and the merge risk when the run judged them, as the pull request's announcement has them.
 * @param input The revised run's input, whose item is the card.
 * @param pull The pull request the change was pushed to.
 * @param summary What was done, which every caller writes, so a notice never claims more than was done.
 * @param judged The kind of change and the risk, when the run judged them; a person's pull request has neither.
 * @returns The notice.
 */
export function reviewDone(
  input: RunInput,
  pull: NoticePull,
  summary: string,
  judged?: Judged,
): OtherNotice {
  return {
    kind: 'review_done',
    card: cardOf(input.item),
    summary,
    behalf: behalfOf(input),
    pulls: [pull],
    risk:
      judged === undefined
        ? undefined
        : { level: levels[judged.risk], reasons: [judged.riskReason], notices: [] },
    ...(judged === undefined ? {} : { change: changes[judged.type] }),
  };
}

/**
 * Names the person whose request a card is, when the feeder named one.
 * @param input The run input.
 * @returns The person, or undefined.
 */
function behalfOf(input: RunInput): NoticePerson | undefined {
  const asker = input.item.requestedBy;
  return asker === undefined ? undefined : { name: asker.name, email: asker.email };
}

/**
 * The notice for a card triage declined because only a person can resolve it, posted where questions go.
 * @param input The run's input, whose item is the card.
 * @param reason Why only a person can, in triage's words.
 * @param ask What the person must do in one sentence, when triage said it; else a reason too long for the brief is told by its last sentence, which says what to do.
 * @returns The notice.
 */
export function declinedNotice(input: RunInput, reason: string, ask?: string): OtherNotice {
  const brief = briefOf(
    'A person needs to take it from here.',
    ...(ask === undefined ? [] : [ask]),
    `This needs a person, not a code change: ${reason}`,
    reason.split(/(?<=[.!?])\s+(?=[A-Z])/).at(-1) ?? reason,
    'This card needs a person, not a code change',
  );
  return { kind: 'declined', card: cardOf(input.item), reason, brief };
}

/** The choice a question to close a finding in its scanner offers, in the order of its answers. */
const closeChoice = 'Should I close it in the scanner, work on it, or stop?';

/**
 * The question triage asks before a scanner finding is closed: why, the note the scanner would keep, and the choice. It recommends nothing, since the finding's own text may have shaped it.
 * @param reason Triage's reason.
 * @param note The note the scanner would keep.
 * @returns The question, with where to answer, and its brief.
 */
export function closeQuestion(reason: string, note: string): Asking {
  const keeps = `If you close it, the scanner keeps this note, or your own words when you add some: "${plain(note)}"`;
  return {
    prompt: `${sentence(plain(reason))} ${keeps} ${closeChoice} ${answerWhere}`,
    brief: briefOf(closeChoice, note, 'I think this finding needs no code change'),
  };
}

/**
 * The comment a card gets when a person chose to close its finding in the scanner.
 * @param note The note the scanner keeps.
 * @returns The comment.
 */
export function silencedText(note: string, proof: readonly ProofLine[]): string {
  return [
    `I asked the scanner to close this finding, with this note: "${plain(note)}". If the scanner refuses, the finding stays open and this run's page says why.`,
    ...proofLines(proof),
  ].join('\n');
}

/** One line of code a close quotes. */
interface ProofLine {
  readonly repository: string;
  readonly path: string;
  readonly quote: string;
}

/**
 * Lists the lines of code a close rests on, so people can check it.
 * @param proof The lines, none for a close a person decided without them.
 * @returns The comment's lines, none for no proof.
 */
function proofLines(proof: readonly ProofLine[]): readonly string[] {
  if (proof.length === 0) return [];
  return [
    'I checked these lines on the default branch:',
    ...proof.map(
      (line) => `- ${plain(line.repository)}, ${plain(line.path)}: ${plain(line.quote)}`,
    ),
  ];
}

/**
 * The comment on a batch whose close covers only some of its findings: which ones were closed, the note and the lines it rests on, and that the others are worked.
 * @param note The note the scanner keeps.
 * @param proof The lines the close rests on.
 * @param closed The findings closed.
 * @returns The comment.
 */
export function closedPartText(
  note: string,
  proof: readonly ProofLine[],
  closed: readonly string[],
): string {
  return [
    `I asked the scanner to close ${closed.map(plain).join(', ')}, with this note: "${plain(note)}". I am working on the other findings of this card.`,
    ...proofLines(proof),
  ].join('\n');
}

/**
 * The notice for a question; the engine puts a question into the run's thread instead, naming whoever answered there, once a person answered in it.
 * @param item The card the question is about.
 * @param waitStep The wait the question is for.
 * @param count How many questions for that wait were asked, this one included, or the key that names the question.
 * @param question The question, its one sentence brief, and whether only the person who asked for the run answers it, such as a pull request's author.
 * @param pulls The run's open pull requests, in order, none before the first one opens.
 * @returns The notice and the key that keeps it once.
 */
export function questionNotice(
  item: NoticeItem,
  waitStep: string,
  count: number | string,
  question: Asking & { readonly personal?: boolean },
  pulls: readonly NoticePull[] = [],
): { readonly notice: OtherNotice; readonly key: string } {
  const first = `question:${waitStep}`;
  const notice: OtherNotice = {
    kind: 'question',
    card: cardOf(item),
    question: question.prompt,
    brief: question.brief,
    ...(question.personal === true ? { personal: true as const } : {}),
  };
  return {
    key: typeof count === 'number' && count <= 1 ? first : `${first}:${count}`,
    notice: pulls.length === 0 ? notice : { ...notice, context: { pulls } },
  };
}

/**
 * The question a parked CI repair asks: after as many fixes as `max_repairs` allows CI still fails, or the fixer would not fix it.
 * @param check The checks that failed for real.
 * @param fixes The fixes pushed so far.
 * @param refusal The fixer's reason, when it would not fix the failure.
 * @returns The question, with where to answer last, and its brief.
 */
export function ciFailingQuestion(check: string, fixes: number, refusal?: string): Asking {
  const named = clip(check, 120);
  const failed =
    refusal === undefined
      ? `CI still fails after ${fixes} ${fixes === 1 ? 'fix' : 'fixes'}: ${named}`
      : `I couldn't fix the failing CI check ${named}`;
  const opening =
    refusal === undefined ? `${failed}.` : `${failed}. ${sentence(clip(refusal, 120))}`;
  return {
    prompt: `${opening} ${onceMoreChoice} ${answerWhere}`,
    brief: briefOf(onceMoreChoice, failed, 'CI still fails on my pull request'),
  };
}

/**
 * What a card says when a person answered stop to a parked CI repair: the pull request is open and stays a draft.
 * @param link The pull request's link.
 * @returns The comment.
 */
export function ciStoppedAskedText(link: string): string {
  return `Stopped. My pull request ${link} stays a draft.`;
}

/**
 * The question a parked catch-up asks: the pull request conflicts with its base and a second attempt to merge the base into it failed.
 * @param link The pull request's link.
 * @param branch The base branch.
 * @param reason Why the last attempt failed.
 * @returns The question, with where to answer last, and its brief, which names no link, since a channel shows the card instead.
 */
export function catchUpQuestion(link: string, branch: string, reason: string): Asking {
  return {
    prompt: `My pull request ${link} conflicts with ${branch}, and I could not merge ${branch} into it twice. ${sentence(clip(reason, 200))} ${onceMoreChoice} ${answerWhere}`,
    brief: briefOf(
      onceMoreChoice,
      `My pull request conflicts with ${branch}, and I could not merge ${branch} into it twice`,
      'My pull request conflicts with its base, and I could not merge the base into it twice',
    ),
  };
}

/**
 * What a card says when a person answered stop to a parked catch-up: the pull request stays open as it is.
 * @param link The pull request's link.
 * @returns The comment.
 */
export function catchUpStoppedText(link: string): string {
  return `Stopped. My pull request ${link} stays open, and still conflicts with its base.`;
}
