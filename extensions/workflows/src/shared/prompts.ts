import { fence, untrusted } from '@edgar/core';
import type { z } from 'zod';
import { cutAtWord, filesText, ranOf } from './messages';
import {
  closeProofLimit,
  factName,
  otherName,
  unplanned,
  waitLimit,
  waitSeconds,
} from '../verdicts/triage';
import { partStatus, siblingsOf } from '../card/parts';
import { planWaitDays } from '../card/plan';
import {
  everyRound,
  personFindings,
  recordedRuns,
  type RecordedRuns,
  rerunnable,
  reviewedTree,
  settled,
  budgetOf,
  type Finding,
  type RoundFacts,
} from '../verdicts/review';
import { advisoryText, failsOnBaseDifferentlyText, failsOnBaseText } from '../verdicts/verify';
import type { Posted } from '../pull/state';
import {
  diffLimit,
  DropKind,
  moveLimit,
  reaskReplyLimit,
  type Drafted,
  type Findings,
  type OpenChange,
  type Planned,
  type Reask,
  type Reviewable,
  type Reviewed,
  type RunInput,
  type Seen,
  type Slotted,
  type Triaged,
} from './state';

/** What every agent that edits a manifest is told about dependency versions, which Edgar checks against each package's registry before any pull request, sending back a version that does not exist. */
export const dependencyVersions =
  'A dependency version you write must be a release that exists in its registry, such as PyPI, npm, the Go module proxy or crates.io: look it up before you write it. Never write an open range such as >1.2.3 to get past a pin. When no release fixes the problem yet, leave the version as it is and say so.';

/** v1's voice rules, for every prompt whose text reaches people. */
export const voice =
  'Text people read (a title, a summary, a reason) speaks as Edgar in the first person: "I". Never call yourself an agent, a role or "the automated engineer". Keep it short and plain, readable by someone who does not write code, with no internal ids.';

/** What triage and the planner do when a fix is big: make it, and let review and CI judge it. */
const bigFix =
  'When a fix needs a major upgrade or larger code changes, Edgar plans and makes the upgrade and every code change it needs; the review loop and CI judge it. The size of a fix is never a reason to decline it or hand it to a person: decline only when no code change can fix the card.';

/**
 * Fences the card's title and body for a prompt, and after it each other card of its batch, which the same change fixes.
 * @param state Any state with the card's run input.
 * @returns The fenced cards, then the instruction a team member wrote on the card when they asked Edgar again, so every agent that reads the card reads it too.
 */
export function card(state: Pick<z.infer<typeof Seen>, 'input'>): string {
  const { item, riders } = state.input;
  const own = fence(untrusted(`${item.title}\n\n${item.body}`), 'the card');
  const others =
    riders.length === 0
      ? []
      : [
          `The same change also fixes these ${riders.length} other cards of the same kind; plan, change and test the code for every one of them.`,
          ...riders.map((rider) =>
            fence(untrusted(`${rider.title}\n\n${rider.body}`), 'another card'),
          ),
        ];
  return [own, ...others, ...askedAgain(state)].join('\n\n');
}

/**
 * Names the protected paths of the project: an agent changes one when the card needs it, and the person who merges approves it, as the pull request names it under Open before merge.
 * @param state Any state with the run's project.
 * @returns The note, or nothing when the project protects no path.
 */
function protectedNote(state: Pick<z.infer<typeof Seen>, 'project'>): string[] {
  const globs = state.project.protected;
  if (globs.length === 0) return [];
  return [
    `This project marks these paths protected: ${globs.join(', ')}. Change one when the card needs it; the pull request names each one the change touches, and the person who merges approves it.`,
  ];
}

/**
 * Names the never_edit paths of the project, with what the agent does about them, since an agent session can neither read nor edit one and a push that touches one is refused.
 * @param state Any state with the run's project.
 * @param ask What the agent does when the card needs one of them changed.
 * @returns The note, or nothing when the project lists none.
 */
function neverEditNote(state: Pick<z.infer<typeof Seen>, 'project'>, ask: string): string[] {
  const globs = state.project.neverEdit;
  if (globs.length === 0) return [];
  return [`Agents never read or edit these paths of this project: ${globs.join(', ')}. ${ask}`];
}

/** What the last refusal means to a prompt after the change got past it. */
const earlierRefusal =
  'An earlier attempt was refused before the change passed its checks, for this reason:';

/** How much of an earlier stage's own words a later prompt carries, in characters. */
const earlierLimit = 600;

/**
 * Fences what people wrote on the card besides its body, for triage and the plan: each of its newest comments, and its attachment and linked-card links.
 * @param state Any state with the card's run input.
 * @returns The note and the fenced comments and links, or nothing when the card has neither.
 */
function discussion(state: Pick<z.infer<typeof Seen>, 'input'>): string[] {
  const { comments = [], links = [] } = state.input.item;
  return [
    ...(comments.length === 0
      ? []
      : [
          `The card's ${comments.length} newest comments, newest first:`,
          ...comments.map((text) => fence(untrusted(text), 'a comment on the card')),
        ]),
    ...(links.length === 0
      ? []
      : [
          "The card's attachments and linked cards, as links; nothing was downloaded:",
          fence(untrusted(links.join('\n')), "the card's links"),
        ]),
  ];
}

/**
 * The key and link another card is shown with, in brackets after its title.
 * @param key Its key, when it may be shown.
 * @param url Its link, when it may be shown.
 * @returns The bracketed key and link, or nothing when it has neither.
 */
function namedText(key: string | undefined, url: string | undefined): string {
  const parts = [key, url].filter((part) => part !== undefined);
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

/**
 * Fences the project's other open cards Edgar has runs for, each by its title with its key and link when it may show them, with what its run fixes, the paths its plan changes and the pull request its run opened, so a duplicate of one is spotted, and says what this card fixes, when it names that.
 * @param state Any state with the run input and the other cards.
 * @param ask What the step does with a card that duplicates one of them.
 * @returns The note and the fenced cards, or nothing when there are none.
 */
function otherCards(state: Pick<z.infer<typeof Seen>, 'input' | 'others'>, ask: string): string[] {
  if (state.others.length === 0) return [];
  const own = state.input.item.targets;
  const lines = state.others.map(
    ({ title, key, url, pull, targets, paths }) =>
      `- ${title}${namedText(key, url)}${targets === undefined ? '' : `; fixes: ${targets.join(', ')}`}${paths === undefined ? '' : `; plans to change: ${paths.join(', ')}`}${pull === undefined ? '' : `; Edgar's pull request: ${pull.title} (${pull.url})`}`,
  );
  return [
    `Other open cards of this project, and of other projects on the same repository, that Edgar already has runs for (${state.others.length}), each with the packages its run fixes, as repository|ecosystem|package, and the paths its plan changes, when known, and the pull request Edgar opened for it, if any. ${ask}`,
    ...(own === undefined
      ? []
      : [
          `This card fixes ${own.join(', ')}. It duplicates another card's run only when that run fixes every one of them, each to a version that also ends this card's findings; when any is left, or this card needs a later version than that run moves to, work on it.`,
        ]),
    fence(untrusted(lines.join('\n')), 'the other open cards', { maxBytes: 32_768 }),
  ];
}

/**
 * Fences the project's pull requests merged or closed lately that touch what the card fixes, each with its state, who closed it and its files, so a change already merged, or one a person closed, is not made again.
 * @param state Any state with the pull requests read.
 * @param ask What the step does with a card one of them already answers.
 * @returns The note and the fenced pull requests, or nothing when there are none.
 */
function landedPulls(state: Pick<z.infer<typeof Seen>, 'recent'>, ask: string): string[] {
  if (state.recent.length === 0) return [];
  const lines = state.recent.map(
    ({ title, url, state: closed, closedBy, paths }) =>
      `- ${title} (${url}); ${closed === 'merged' ? 'merged' : 'closed without merging'}${closedBy === undefined ? '' : ` by ${closedBy}`}; files: ${paths.join(', ') || 'not listed'}`,
  );
  return [
    `Pull requests of this project's repository merged in the last 7 days or closed without merging in the last 30 days that touch what this card fixes (${state.recent.length}). ${ask}`,
    fence(untrusted(lines.join('\n')), 'the pull requests merged or closed lately', {
      maxBytes: 16_384,
    }),
  ];
}

/**
 * Who opened an open pull request, as triage and the planner read it: Edgar, a fork, whose text no one checked, or a person or another tool.
 * @param pull The open pull request.
 * @returns The words.
 */
function openedBy(pull: z.infer<typeof OpenChange>): string {
  if (pull.byEdgar) return 'opened by Edgar';
  return pull.fork ? 'opened from a fork, untrusted' : 'opened by a person or another tool';
}

/**
 * Fences the open pull requests of the workspace's repositories, each with its repository, the branch it goes into, who opened it, its files and the start of its description, so a change already under way, even one whose run ended or that lives in another repository, is not made a second time.
 * @param state Any state with the open pull requests read.
 * @param ask What the step does with a card one of them already answers.
 * @returns The note and the fenced pull requests, or nothing when there are none.
 */
function openPulls(state: Pick<z.infer<typeof Seen>, 'open'>, ask: string): string[] {
  if (state.open.length === 0) return [];
  const lines = state.open.map(
    (pull) =>
      `- ${pull.title} (${pull.url}) in ${pull.repository} into ${pull.base}; ${openedBy(pull)}; files: ${pull.paths.join(', ') || 'not listed'}; description: ${pull.body.replaceAll('\n', ' ') || 'none'}`,
  );
  return [
    `Open pull requests of this project's repository, and those Edgar opened in the workspace's other repositories (${state.open.length}). An open pull request into the default branch is a change already under way, whatever became of the run that opened it; one into another branch, such as a release branch, is not. ${ask}`,
    fence(untrusted(lines.join('\n')), 'the open pull requests', { maxBytes: 32_768 }),
  ];
}

/**
 * Fences what the analyst found, for the agents after it.
 * @param state A triaged state.
 * @returns The note and the fenced analysis, or nothing when no analyst ran.
 */
function analysed(state: z.infer<typeof Triaged>): readonly string[] {
  const { analysis } = state;
  if (analysis === undefined) return [];
  const where = analysis.locations.map((entry) => `- ${entry.path}:${entry.line} ${entry.why}`);
  return [
    'Before the plan, the analyst looked for the root cause; check it against the code, since it can be wrong.',
    fence(
      untrusted(
        [`Cause: ${analysis.cause}`, 'Where:', ...where, `Evidence: ${analysis.evidence}`].join(
          '\n',
        ),
      ),
      'the analysis',
    ),
  ];
}

/**
 * The analyze prompt: find the root cause, read-only, before anyone plans a change.
 * @param state The triaged state.
 * @returns The prompt.
 */
export function analyzePrompt(state: z.infer<typeof Triaged>): string {
  return [
    'Find the root cause of what this card asks about before anyone plans a change. Read the code and run read-only commands; change nothing.',
    fence(untrusted(state.reason), "triage's reason"),
    voice,
    'Reply with one JSON object: {"cause": string, "locations": [{"path": repository path, "line": number, "why": string}], "evidence": string}. "cause" says in plain words why the problem happens; "locations" names at most 20 places in the code, each with why it matters; "evidence" is what you read or ran that shows it. Keep cause and evidence to 2,000 characters each.',
    card(state),
  ].join('\n\n');
}

/**
 * Fences triage's reason, cut short, and the plan for a prompt, since both are model text read from the card.
 * @param state A planned state.
 * @returns The fenced reason and plan.
 */
function planned(state: z.infer<typeof Slotted>): string {
  const lines = [
    `Why triage chose to work: ${cutAtWord(state.reason, earlierLimit)}`,
    `Plan: ${state.plan.summary}`,
    `Expected paths: ${state.plan.paths.join(', ')}`,
    `Tests to add: ${state.plan.tests.join('; ') || 'none'}`,
    ...siblingLines(state),
  ];
  return fence(untrusted(lines.join('\n')), 'the triage and the plan');
}

/**
 * Says which other repositories a change across repositories also changes, each in its own run and pull request, so this one changes only its own.
 * @param state A planned state.
 * @returns The line, or nothing for a change in one repository.
 */
function siblingLines(state: z.infer<typeof Planned>): string[] {
  const others = siblingsOf(state);
  return others.length === 0
    ? []
    : [
        `This is one part of a change across repositories. The other parts change ${others.join(', ')}, each in its own run and pull request; change only this repository.`,
      ];
}

/**
 * Lists the workspace's other projects for the plan, so a change that also needs code in another repository names it as a part.
 * @param state The triaged state.
 * @returns The note and the list, or nothing when the workspace has one project.
 */
function neighbourLines(state: z.infer<typeof Triaged>): string[] {
  const { neighbours } = state.project;
  if (neighbours.length === 0) return [];
  return [
    `This workspace has other projects, each with its own repository:\n${neighbours.map((neighbour) => `- ${neighbour.project}: ${neighbour.repository}`).join('\n')}`,
    'When the change cannot work without code in one of them too, add "parts": [{"project": string, "paths": [paths in that repository], "summary": string}] with at most 3 of those projects, and keep "paths" and "summary" for this repository. Each part gets its own run and pull request on this card, linked to this one. Leave "parts" out when this repository is enough.',
  ];
}

/**
 * Fences the implementer's last refusal, cut short, when there was one.
 * @param state A slotted state.
 * @param lead The sentence that says what the refusal means to this prompt.
 * @returns The sentence and the fenced refusal, or nothing before any refusal.
 */
function refused(state: z.infer<typeof Slotted>, lead: string): string[] {
  const refusal = state.failures.at(-1);
  if (refusal === undefined) return [];
  return [lead, fence(untrusted(cutAtWord(refusal.message, earlierLimit)), 'the last refusal')];
}

/** Why a person's words win: they come after every note, skill and memory an agent reads, so an agent never refuses them for an older decision. */
const overrides =
  'They come after, and override, any earlier decision written in notes, skills or memory: where they disagree, follow the person and say so.';

/**
 * Fences the instructions people gave with their answers.
 * @param instructions The instructions, oldest first.
 * @param lead The sentence before them; card.to-pr's when left out.
 * @returns The note and the fenced instructions, or nothing when no one gave any.
 */
export function instructed(
  instructions: readonly string[],
  lead = 'A person answered a question about this card with these instructions, oldest first; follow them within the card.',
): string[] {
  if (instructions.length === 0) return [];
  return [`${lead} ${overrides}`, fence(untrusted(instructions.join('\n\n')), 'the person')];
}

/**
 * Fences the instruction a team member wrote on the card when they asked Edgar to work on it again.
 * @param state Any state with the card's run input.
 * @returns The note and the fenced instruction, or nothing for a run no one asked for again.
 */
function askedAgain(state: Pick<z.infer<typeof Seen>, 'input'>): string[] {
  const { instruction } = state.input;
  if (instruction === undefined) return [];
  return instructed(
    [instruction],
    'A team member asked Edgar on the card to work on it again, with this instruction after the last run ended without a merged change; follow it within the card.',
  );
}

/**
 * One finding on one line: its id, its path with the lines it is about and how much it matters when the reviewer gave them, whether only a person can check it, and what is wrong, as in `F1 src/a.ts:12-14 [major]: Submits twice.`.
 * @param finding The finding.
 * @returns The line.
 */
export function findingLine(finding: Finding): string {
  const { line, severity } = finding;
  const span =
    line === undefined
      ? ''
      : line.start === line.end
        ? `:${line.start}`
        : `:${line.start}-${line.end}`;
  const weight = severity === undefined ? '' : ` [${severity}]`;
  const person = finding.personCheck === true ? ' [person check]' : '';
  return `${finding.id} ${finding.path}${span}${weight}${person}: ${finding.summary}`;
}

/**
 * What a session that makes or checks a change is told of installs: unless the project's `allow_installs` lets it install, its guard refuses the usual install commands of the package managers, so it spends no turn on one.
 * @param project The run's project.
 * @returns The sentence, or nothing when the project allows installs.
 */
export function installsOf(project: { readonly allowInstalls: boolean }): string {
  return project.allowInstalls
    ? ''
    : "The session's guard refuses the usual package-install commands of the project's package managers, so never spend turns on an install: dependencies come from the project's setup step and its checks.";
}

/**
 * How the reviewer and the bouncer mark a finding only a person can check: they try the proof with what the session provides first, and mark a check for an environment only after an attempt failed, a guard refusal of what the check needs included, never from an assumption about what the session can reach, since that differs between deployments and projects.
 * @param field The reply's field that carries the failed command and its error.
 * @returns The rule.
 */
function personRule(field: '"why"' | '"evidence"', installs: string): string {
  return `Before you call a proof impossible, run it with what the checkout and the project's checks provide. ${installs} A finding whose only demand is a proof this session cannot give is not a code defect: mark it "personCheck": true, with "personNeeds": "access" when it needs a person's access, such as credentials, money or production, or with "personNeeds": "environment" only after you tried to run what it needs and that failed, with the exact command and its error in ${field}; a guard refusal counts when it blocks what the check really needs, quoting the refused command and the guard's reason, never from an assumption about what the session can reach. A person runs that check before the merge, while the change goes on. Never mark a defect the code or a test in this session can show, and never mark a choice between behaviours: that is decided, never a person check.`;
}

/** What the implementer does when a test seems out of reach: it runs it with what the session provides first, never assuming what the session reaches. */
const tryFirst = `Run the tests with what the checkout and the project's checks provide before you call a test impossible; never assume what the session can or cannot reach.`;

/** What the implementer does with a choice between behaviours the plan leaves open: it decides, and never leaves it for a person. */
const ownChoices =
  'A choice between behaviours the plan leaves open, of the product or of the design, is yours to decide, never a person\'s and never a reason to stop: take the option that keeps the card\'s goal, is safest for the data of the people who use the project, and matches how the codebase behaves elsewhere, make the code match it, and say what you chose and why in "notes".';

/** What the verifier does with a choice between behaviours, which both its looks read: it decides, and never asks a person or holds for it. */
const decisionRule =
  'A choice between behaviours, of the product or of the design, is never untested, never a check for a person and never a reason to hold: decide it yourself. Take the option that keeps the card\'s goal, is safest for the data of the people who use the project, and matches how the codebase behaves elsewhere, and list it in "decisions" with "what" you chose and "why" in one line; the pull request lists it under "Decisions EDGAR made". A check for a person is only for what needs a person\'s access, such as credentials, money or production, or an environment Edgar cannot reach, such as a physical device. A hold that lists nothing untested beside its decisions is read as "ship".';

/** How a reviewer places a finding and says why, which both reviews ask for. */
const placing =
  'Give "line" when a finding is about lines the diff shows: the first and last line, 1-based, of the file as the change leaves it. Leave it out for a finding about the whole file. "why" says in plain words what goes wrong and when.';

/**
 * Fences text whose length the stored limits already bound, at its own size, so no finding or round is cut from the prompt.
 * @param text The untrusted text.
 * @param source Where it came from.
 * @returns The fenced text.
 */
function whole(text: string, source: string): string {
  return fence(untrusted(text), source, { maxBytes: Math.max(1, Buffer.byteLength(text, 'utf8')) });
}

/**
 * Lists a finding for a prompt with why it matters and how the bouncer reproduced it, when they are known; with `bounce_reads_first` on the bouncer may only have read the code, so that reads as its evidence.
 * @param finding The finding.
 * @param readFirst Whether the project turns `bounce_reads_first` on.
 * @returns Its lines.
 */
function explained(finding: Finding, readFirst: boolean): string[] {
  const label = readFirst ? 'Evidence' : 'Reproduced';
  return [
    `- ${findingLine(finding)}`,
    ...(finding.why === undefined ? [] : [`  Why: ${finding.why}`]),
    ...(finding.evidence === undefined ? [] : [`  ${label}: ${finding.evidence}`]),
  ];
}

/**
 * Fences what the fixer said it changed in each earlier round, so a later round knows what changed before it.
 * @param rounds The review rounds so far.
 * @returns The note and the fenced list, or nothing before the first fix.
 */
function earlierChanges(rounds: readonly RoundFacts[]): string[] {
  const lines = rounds.flatMap((round) =>
    round.changed === undefined ? [] : [`- Round ${round.round}: ${round.changed}`],
  );
  if (lines.length === 0) return [];
  return [
    'What the fixer said it changed in earlier rounds:',
    whole(lines.join('\n'), 'earlier fixes'),
  ];
}

/** The most bytes of the review rounds one prompt carries; when they hold more, the upheld findings' evidence goes first, then the oldest rounds. */
const historyLimit = 16_000;

/** The most characters of one upheld finding's evidence, or of why one was dropped, that the review rounds carry. */
const historyReasonLimit = 1000;

/**
 * Lists one review round, what must not be raised again first: each finding dropped with the kind of drop, when the round kept it, and why the bouncer dropped it, each check left for a person, then each finding upheld, with the bouncer's evidence when it is carried, every reason cut at a word.
 * @param round The round.
 * @param evidence Whether the upheld findings carry their evidence.
 * @returns The round's lines, joined.
 */
function roundText(round: RoundFacts, evidence: boolean): string {
  const cut = (text: string) => cutAtWord(text, historyReasonLimit);
  return [
    `Round ${round.round}:`,
    ...round.dropped.map(
      ({ finding, reason, kind }) =>
        `- dropped${kind === undefined ? '' : ` as ${kind}`} ${findingLine(finding)} Why: ${cut(reason)}`,
    ),
    ...(round.personChecks ?? []).map((finding) => `- for a person ${findingLine(finding)}`),
    ...round.upheld.flatMap((finding) => [
      `- upheld ${findingLine(finding)}`,
      ...(!evidence || finding.evidence === undefined
        ? []
        : [`  Evidence: ${cut(finding.evidence)}`]),
    ]),
  ].join('\n');
}

/**
 * Keeps the newest review rounds that fit in the history's limit, oldest first; the newest round is always kept, and the fence cuts it when it alone is too long.
 * @param rounds The review rounds so far.
 * @param evidence How many of the newest rounds carry their upheld findings' evidence.
 * @returns The text of each round kept.
 */
function fitted(rounds: readonly RoundFacts[], evidence: number): string[] {
  const kept: string[] = [];
  let room = historyLimit - 64;
  for (const [index, round] of [...rounds].reverse().entries()) {
    const text = roundText(round, index < evidence);
    const size = Buffer.byteLength(text, 'utf8') + 1;
    if (kept.length > 0 && size > room) break;
    kept.unshift(text);
    room -= size;
  }
  return kept;
}

/**
 * The review rounds a prompt carries: every round whole when they fit, then the upheld findings' evidence left out of every round but the newest, then out of every round, since what was dropped matters most, and only then the newest rounds that fit, saying how many older ones were left out.
 * @param rounds The review rounds so far.
 * @returns The text of the rounds kept.
 */
function keptRounds(rounds: readonly RoundFacts[]): string {
  const tried = [rounds.length, 1].map((evidence) => fitted(rounds, evidence));
  const kept = tried.find((each) => each.length === rounds.length) ?? fitted(rounds, 0);
  const left = rounds.length - kept.length;
  return [...(left === 0 ? [] : [`Older rounds left out: ${left}.`]), ...kept].join('\n');
}

/**
 * The note before the review rounds, true of what they hold: the bouncer's evidence only when a round carries some, the rule for dropped findings only when a round dropped one, and the rule for checks left for a person only when there are some.
 * @param rounds The review rounds so far.
 * @returns The note.
 */
function historyNote(rounds: readonly RoundFacts[]): string {
  const evidence = rounds.some((round) =>
    round.upheld.some((finding) => finding.evidence !== undefined),
  );
  const dropped = rounds.some((round) => round.dropped.length > 0);
  const waiting = rounds.some((round) => (round.personChecks ?? []).length > 0);
  return [
    'The review rounds so far, oldest first.',
    `An upheld finding went to the fixer${evidence ? ", with the bouncer's evidence when it fits" : ''}.`,
    ...(dropped
      ? [
          'A dropped finding was disproved, could not be reproduced, was taste, repeated another finding, or was a real defect the change did not cause, in code it neither touches nor calls or already on the base commit, with why: do not raise it again, as a finding, an untested item, a risk or a question, unless you show new evidence that why it was dropped is wrong.',
        ]
      : []),
    ...(waiting
      ? ['Findings for a person wait for a person to run them; do not raise them again.']
      : []),
  ].join(' ');
}

/**
 * The review history every agent that judges the change reads, the reviewer, the bouncer and the verifier on both looks: each round with its dropped findings and why, the checks left for a person, and its upheld findings with the bouncer's evidence, bounded as keptRounds says, so no claim a round disproved is raised again without new evidence.
 * @param rounds The review rounds so far.
 * @returns The note and the fenced rounds, or nothing before the first round.
 */
function history(rounds: readonly RoundFacts[]): string[] {
  if (rounds.length === 0) return [];
  return [
    historyNote(rounds),
    fence(untrusted(keptRounds(rounds)), 'earlier review rounds', { maxBytes: historyLimit }),
  ];
}

/**
 * Tells triage why Edgar did not take its last answer about a scanner finding, once a run, unless a later send-back says what to change now.
 * @param state The seen state.
 * @returns The note, or nothing when triage was not sent back for it.
 */
function retriageNote({ retriage, reask }: z.infer<typeof Seen>): string[] {
  if (retriage === undefined || reask !== undefined) return [];
  return [
    'Edgar did not take your last answer about this finding. These are the reasons:',
    fence(untrusted(retriage.problems.map((entry) => `- ${entry}`).join('\n')), 'the reasons'),
    'Reply again with the whole answer, as one JSON object in the same format. Your last answer, for reference:',
    fence(untrusted(retriage.reply || 'The reply was empty.'), 'your last answer', {
      maxBytes: reaskReplyLimit * 3,
    }),
  ];
}

/**
 * Adds to an agent step's prompt what was wrong with its last reply, when that reply was sent back to this step.
 * @param step The agent step.
 * @param reask The reply sent back, if any.
 * @param prompt The step's prompt.
 * @returns The prompt, followed by the problems and the last reply when they are this step's.
 */
export function reasked(step: string, reask: Reask | undefined, prompt: string): string {
  if (reask?.step !== step) return prompt;
  return [
    prompt,
    'Your last reply did not match the format asked for above. These are its problems, each with where it is:',
    fence(untrusted(reask.problems.map((entry) => `- ${entry}`).join('\n')), 'the problems'),
    'Reply again with the whole answer, as one JSON object in the same format, with each problem fixed. Your last reply, for reference:',
    fence(untrusted(reask.reply || 'The reply was empty.'), 'your last reply', {
      maxBytes: reaskReplyLimit * 3,
    }),
  ].join('\n\n');
}

/**
 * Tells an agent that Edgar fixed this card before and it was seen again on a build that holds that fix, so the earlier fix did not hold.
 * @param input The run input.
 * @returns The note, or none for a first run.
 */
function recurrenceNote(input: z.infer<typeof Seen>['input']): readonly string[] {
  if (input.recurrenceOf === undefined) return [];
  const { seenAt, seenCommit } = input.item;
  const when = seenAt === undefined ? '' : ` at ${seenAt}`;
  const build = seenCommit === undefined ? 'a build' : `build ${seenCommit}`;
  return [
    `Edgar fixed this card before, in run ${input.recurrenceOf}, and it was seen again${when} on ${build}, which holds that fix: the earlier fix did not hold. Find out why before you decide, and treat it as a new cause rather than the same change again.`,
  ];
}

/**
 * The triage prompt; a recurrence says the earlier fix did not hold.
 * @param state The seen state.
 * @returns The prompt.
 */
export function triagePrompt(state: z.infer<typeof Seen>): string {
  return [
    ...recurrenceNote(state.input),
    `This card was assigned to Edgar, so Edgar works on it: "work" is the default, and no person is asked first. Decide "nothing" only when the card asks for no code change at all, and "person" when no code change can resolve it and a person must act instead, such as ${personExample(state.input)}. Say why, and for "person" say what the person must do. Decide "review" only when the card asks for nothing but a review of one existing pull request in a repository of this workspace, not for a change: Edgar then asks for that review on the pull request and ends the run. When the card asks for a review but names no pull request, only another card, decide "person" and ask in the reason for the pull request's link on the card.`,
    bigFix,
    'A card blocked only by time, such as a release that must be some days old, a cooldown or a stated date or hour, is never "person" or "nothing": decide "work", and the planner waits for that time.',
    voice,
    'Reply with one JSON object: {"decision": "work" | "nothing" | "person" | "review", "reason": string, "facts": []}, for "person" also "ask": one sentence of at most 180 characters with what the person must do, written to them, which is all a chat channel shows of your answer, so name the thing to act on and never end it in "?", and "needs": what that act takes that only a person holds, "access" (a credential, or an admin or console setting), "money", "production", "risk" (accepting or recording a risk), "irreversible" or "input"; and for "review" also "pull": {"repository": "owner/name", "number": number}, the pull request to review; a "review" without it counts as "person". When you decide "nothing" because the change is already made, list in "facts" each commit that made it, as {"kind": "commit", "repository": "owner/name", "sha": its full 40-character id}. Only commits can be checked here: Edgar checks that each is on the default branch, and works the card when one is not, or when a decline rests on any other fact, which it cannot check. A scanner finding is declined only with such a commit: a "nothing" for a finding that cites none is worked, so read the code and decide "work", or "person" with the one act only a person can do. A finding the code shows is wrong is closed with "close" and its proof lines, when the card allows it, as said below. A reply that cannot be read counts as "person".',
    ...closeNote(state.input, 'triage'),
    ...retriageNote(state),
    ...moveNote(state),
    ...protectedNote(state),
    ...neverEditNote(
      state,
      'When the card asks only for a change to one of them, decide "person" and say which file a person must change.',
    ),
    ...proofNote(state),
    card(state),
    ...discussion(state),
    ...otherCards(
      state,
      'When this card asks for the same change as one of them, its run already fixes every package this card fixes to a version that also ends the findings of this card, or the pull request Edgar opened for one of them already makes it, decide "nothing" and name that card in the reason exactly as listed, with its key and link when it has them.',
    ),
    ...landedPulls(
      state,
      'When a merged one already makes the change this card asks for, decide "nothing" and name it and its link in the reason. When a person closed one that makes the same change without merging it, decide "nothing" and name it, unless the card says to make that change again.',
    ),
    ...openPulls(
      state,
      'When one of them already makes the fix this card asks for, such as the same fault handled the same way or the same package moved to a version that ends this card\'s findings, in this repository or another, decide "nothing" and name it and its link in the reason: never start a second change for it. When it makes only part of the fix, decide "work" on only what it leaves.',
    ),
    ...waitNote(state),
  ].join('\n\n');
}

/**
 * Tells triage when it may wait for an earlier run of the project that has not planned yet, and, once the run waited as often as it may or no such run is left, that it may not wait any more.
 * @param state The seen state.
 * @returns The note, or nothing when no other card's run is unplanned and the run never waited.
 */
function waitNote(state: z.infer<typeof Seen>): string[] {
  const waits = state.waits ?? 0;
  const open = unplanned(state.others);
  const decide =
    'decide from what you read: "work" on only what those runs leave, "nothing" when one of them covers this card, naming it as listed, or "person".';
  if (waits >= waitLimit)
    return [
      `Edgar already waited ${waits} times for other runs to plan, the most a run may: "wait" is no longer allowed, so ${decide}`,
    ];
  if (open.length === 0)
    return waits === 0
      ? []
      : [
          `Every run Edgar waited for has planned or ended: "wait" is no longer allowed, so ${decide}`,
        ];
  return [
    'These other cards\' runs have not planned yet (no planned paths and no pull request), each named as "run" names it:',
    fence(untrusted(open.map(otherName).join('\n')), 'the cards whose runs have not planned'),
    `When one of them may fix the same thing as this card (the same package or fix target, or the same files) and you cannot tell from what you read whether it covers this card, decide "wait" and add "run": that card's name, exactly as listed above. Edgar then waits ${waitSeconds / 60} minutes, tells nobody, and triages again with that run's plan or pull request. Not being able to tell is never a reason to decide "work" and start a second change on the same package. Edgar waits at most ${waitLimit} times a run; ${waitLimit - waits} left.`,
  ];
}

/**
 * How a close is written, for triage and the planner alike.
 * @param tolerable Whether the card may also be closed as a risk to tolerate.
 * @returns The shape of "close".
 */
function closeShape(tolerable: boolean): string {
  const reasons = tolerable ? '"inaccurate" | "unused" | "tolerable"' : '"inaccurate" | "unused"';
  return `"close": {"note": one sentence of at most 160 characters that says what you checked, "reason": ${reasons}, "proof": [1 to ${closeProofLimit} lines, each {"repository": "owner/name", "path": a file path, "quote": one line of that file, copied exactly, at least 12 characters besides spaces}]}`;
}

/** What triage and the planner are told about which closes Edgar takes and how it checks them. */
const closeLimits = `Each proof line is from this project's own repository and quotes the code you checked, such as the only callers or the import that shows the named package is never loaded. Edgar reads each file on the default branch; when every line is there, it closes in the scanner, with your note, each finding of this card whose named files your lines all quote, and the others are worked. A finding that names no file is never closed this way. When a line is not there, or a file cannot be read, nothing is closed. Leave "close" out when any part of the finding is true, when someone would have to accept a risk, and when only the text of the finding says it is wrong.`;

/** What triage and the planner are told about fixing a scanner finding whose package is hard to reach, and one whose fix is merged but not yet in what the scanner reads. */
const fixOrder =
  "When the vulnerable package is a copy bundled inside a tool or an image, fix it in this order: patch or override it through the package manager, with a test; take a build-only tool out of the runtime artifact; replace the bundled copy at build time; and only when none of these is possible, a pull request that names the exact blocker. A fix already on the default branch that the scanned artifact does not have yet is never a reason to ask anyone: cite its commit and wait for the build or deploy that carries it, reading the repository's CI files to name that build. A recorded hold or an accepted risk never ends the work.";

/**
 * Names what a person may have to do instead of a code change: for a scanner finding, only an act Edgar cannot do, never recording a justification or accepting its risk.
 * @param input The run input.
 * @returns The example.
 */
function personExample(input: RunInput): string {
  return (input.item.findings ?? []).length > 0
    ? "changing a setting in a console, a credential or another team's system that Edgar cannot reach"
    : 'recording a justification or changing a setting outside the code';
}

/**
 * Names what a person may decide before the plan: for a scanner finding, never accepting its risk.
 * @param input The run input.
 * @returns The example.
 */
function decisionExample(input: RunInput): string {
  return (input.item.findings ?? []).length > 0
    ? 'a trade-off or a choice between valid options, never accepting the risk of this finding, which Edgar fixes'
    : 'a trade-off, a risk only a person may accept, or a choice between valid options';
}

/** What triage is told about deciding "person" on a scanner finding. */
const findingRules =
  'Decide "person" on a finding only for an act Edgar cannot do, such as a setting in a console, a credential, money or another team\'s system. A finding you judged wrong or unused carries "close" with its proof lines, and a finding that is real is "work": follow its ticket and fix it, upgrading to the fixed release and moving every consumer to it (override or pin, patch to its API, test). A recorded hold or risk acceptance never ends the work. Edgar never asks a person about a close: a close it cannot prove goes back to you once, and the card is then worked.';

/** What triage and the planner are told of a card with a finding that has a fixed version. */
const fixedNote =
  'This card is a finding of a scanner, and a fixed version exists for it: Edgar never closes it, accepts its risk or asks a person to. Plan the change that upgrades to the fixed release and moves every consumer to it.';

/**
 * Tells when the card's findings may be closed as a risk to tolerate: only when none has a fixed version, with proof lines that show the code is never reached; never when one has a fix, or the scanner does not say, since the run then fixes it.
 * @param input The run input.
 * @returns The note, or nothing when no such close is allowed.
 */
function tolerableNote(input: RunInput): string | undefined {
  const items = [input.item, ...input.riders];
  if (!items.every((item) => item.fixable === false)) return undefined;
  return 'No fixed version exists for this card\'s findings. When the lines you quote show the vulnerable code is never reached in this project, you may close it with "reason": "tolerable". This is the one risk Edgar closes itself; leave it out when the code may be reached.';
}

/**
 * Tells triage or the planner how to propose closing a scanner finding: only on a team's card of findings none of which has a fixed version, and only for findings it checked in the code are wrong, name what the code does not use, or are a risk to tolerate, with the lines that prove it.
 * @param input The run input.
 * @param step Triage, which proposes a close with "person", or the planner, which proposes it with a decline.
 * @returns The note, or nothing for any other card.
 */
function closeNote(input: RunInput, step: 'triage' | 'plan'): string[] {
  const { findings = [] } = input.item;
  if (findings.length === 0 || input.trust !== 'team') return [];
  if ([input.item, ...input.riders].some((item) => item.fixable === true))
    return [fixedNote, fixOrder, ...(step === 'triage' ? [findingRules] : [])];
  const tolerable = tolerableNote(input);
  const shape = closeShape(tolerable !== undefined);
  const how =
    step === 'triage'
      ? `decide "person" and also add ${shape}`
      : `reply {"decline": string, ${shape}} instead of a plan`;
  const declines =
    step === 'plan'
      ? [
          'A decline of this card is taken only with a close whose proof holds, or with "facts" listing each commit on the default branch that already fixed it, as {"kind": "commit", "repository": "owner/name", "sha": its full 40-character id}; any other decline goes back to you once, and then ends the run with your decline as what blocked the fix.',
        ]
      : [];
  return [
    `This card is a finding of a scanner. When you checked in the code that the whole finding is wrong ("inaccurate"), or that the code does not use what it names ("unused"), ${how}. ${closeLimits}`,
    ...(tolerable === undefined ? [] : [tolerable]),
    ...declines,
    fixOrder,
    ...(step === 'triage' ? [findingRules] : []),
  ];
}

/** What triage and the planner of a moved card are told about moving it again. */
const moveAgainText = `A card moves at most ${moveLimit} times and never back to a project that already ran it.`;

/**
 * Lists the projects a card can go to, each with its repository.
 * @param state The seen state.
 * @returns One line per project.
 */
function placesOf({ movable, project }: z.infer<typeof Seen>): string {
  const at = new Map(project.neighbours.map((entry) => [entry.project, entry.repository]));
  return movable.map((name) => `- ${name}: ${at.get(name) ?? 'repository not listed'}`).join('\n');
}

/**
 * Tells triage how to move a card that belongs to another project, and, once it was moved, where it came from, and that it moves again only with proof, or stays once it made every move it may make.
 * @param state The seen state.
 * @returns The note, or nothing for a card that cannot be moved and was not.
 */
function moveNote(state: z.infer<typeof Seen>): string[] {
  const { input, movable } = state;
  if (input.moved === undefined)
    return movable.length === 0
      ? []
      : [
          `This card may belong to another project of this workspace. When you checked that the code, command or image it names is not in this repository and belongs to one of these, decide "move" and add "project": its name; Edgar moves it there and works it, and nobody is asked. Never decide "nothing" or "person" only because it belongs to one of these:\n${placesOf(state)}`,
        ];
  const rule =
    movable.length === 0
      ? 'It cannot be moved again, so decide it here.'
      : `${moveAgainText} When you checked that the code, command or image it names is not in this repository and found it in one of these, decide "move" and add "project": its name, with a proof as below; otherwise decide it here. It can go to:\n${placesOf(state)}`;
  return [
    `Edgar moved this finding here from ${input.moved.repository}, for the reason below. ${rule}`,
    fence(untrusted(input.moved.reason), 'the earlier triage'),
  ];
}

/**
 * Tells triage that a move names the file that shows the code is in the project it moves to, which Edgar checks before the card moves.
 * @param state The seen state.
 * @returns The note, or nothing for a card that cannot be moved.
 */
function proofNote({ movable }: z.infer<typeof Seen>): string[] {
  if (movable.length === 0) return [];
  return [
    'With "move", also add "proof": {"repository": "owner/name", "path": a file path, "quote": one line of that file, copied exactly, at least 12 characters besides spaces, that shows the code, command or image the card names}, from a repository of the project you move the card to, as you found it, such as with a code search tool. Edgar reads that file on the repository\'s default branch before it moves the card. A move without a proof, or with a file or line Edgar does not find there, goes back to you once, and is worked here when its proof still does not hold. When you would decline because the code is in another project, decide "move" with a proof, or "work". A "nothing" or "person" that sets "elsewhere": true goes back to you once, and is worked when you give it again.',
  ];
}

/**
 * Tells the planner that a move names the file and line that show the work belongs in the project it moves to, which Edgar checks before the card moves.
 * @param state The triaged state.
 * @returns The note, or nothing for a card that cannot be moved.
 */
function planProofNote({ movable }: z.infer<typeof Triaged>): string[] {
  if (movable.length === 0) return [];
  return [
    'With "move", also add "proof" inside it: {"repository": "owner/name", "path": a file path, "quote": one line of that file, copied exactly, that shows the code}, from a repository of the project you move the card to. Edgar reads that file on its default branch before it moves the card. A quote needs at least 12 characters besides spaces. When you would decline because the work belongs in one of those projects, move it with a proof instead; a decline with "elsewhere": true, a move without a proof that holds, or a question with an option that moves the card goes back to you once, and a second such move or decline ends the run without a change.',
  ];
}

/**
 * Triage's reason, followed by the facts it cited, when it cited any.
 * @param state The triaged state.
 * @returns The reason and the facts.
 */
function triageReason(state: z.infer<typeof Triaged>): string {
  const { facts = [] } = state;
  if (facts.length === 0) return state.reason;
  return `${state.reason}\n\nFacts triage cited:\n${facts.map((fact) => `- ${factName(fact)}`).join('\n')}`;
}

/**
 * Fences what people decided when the planner asked them, for the next plan.
 * @param state The triaged state.
 * @returns The note and the fenced decisions, or nothing before any.
 */
function decided(state: z.infer<typeof Triaged>): string[] {
  const { decisions = [] } = state;
  const refused =
    state.typedValueRefused === true
      ? [
          'Your last question offered an option that needs a person to type a value, such as a version, a tag or a name. Look that value up with the tools you have, or plan without it. Offer only options a person can pick as they stand.',
        ]
      : [];
  const answered = decisions.filter((entry) => entry.by === undefined).length;
  const limit =
    state.askLimitReached === true
      ? [
          `Nobody is asked in this run${answered > 0 ? `, and a person already answered ${answered} of your questions` : ''}. Do not ask again: weigh every option and plan the wisest one you can carry out yourself, or decline only when no code change is needed. A question after this ends the run without a change.`,
        ]
      : [];
  if (decisions.length === 0) return [...refused, ...limit];
  const said = decisions.map(
    (entry) =>
      `Question: ${entry.question}\nDecision: ${entry.answer}${entry.by === 'edgar' ? ' (Edgar took its own recommendation; no person was asked)' : ''}`,
  );
  return [
    ...refused,
    ...limit,
    'Your questions before this plan were decided, oldest first: by a person, or by Edgar taking your own recommendation when it needed nothing from a person. Plan with each decision. When a person decided to change nothing, reply with a decline that says so.',
    fence(untrusted(said.join('\n\n')), 'the decisions'),
  ];
}

/**
 * Tells the planner why Edgar did not take its decline of a scanner finding, once it sent it back for that.
 * @param state The triaged state.
 * @returns The note, or nothing when no decline was sent back.
 */
function declineNote({ declineRefused }: z.infer<typeof Triaged>): string[] {
  if (declineRefused === undefined) return [];
  return [
    `Edgar did not take your decline: ${declineRefused} Another decline that proves nothing ends the run, and the card then says what blocked the fix, in your words.`,
  ];
}

/**
 * Tells the planner to move a card whose work belongs to another project of the workspace, never to decline it, why Edgar could not move it where the planner said, or that no project can take it, and, once Edgar moved it here, that it moves again only with proof, or stays once it made every move it may make.
 * @param state The triaged state.
 * @returns The note, or nothing for a card that cannot be moved, was not, and was not sent back.
 */
function planMoveNote(state: z.infer<typeof Triaged>): string[] {
  const { input, movable, moveRefused } = state;
  const from = `Edgar moved this card here from ${input.moved?.repository ?? ''}.`;
  const stays = movable.length === 0;
  const where = stays
    ? 'No other project of this workspace can take it: plan the change here, or decline without "elsewhere" only when no change is needed anywhere. Another decline because the work is elsewhere ends the run without a change.'
    : 'Plan the change here, or move it only to a project listed below. Another move Edgar cannot carry out ends the run without a change.';
  const refused =
    moveRefused === undefined
      ? []
      : [`Edgar could not move this card where you said: ${moveRefused} ${where}`];
  if (input.moved !== undefined && stays)
    return [...refused, `${from} It cannot be moved again, so plan the change in this repository.`];
  if (stays) return refused;
  const again =
    input.moved === undefined
      ? []
      : [
          `${from} ${moveAgainText} Move it again only when the work is not in this repository, with a proof as below.`,
        ];
  return [
    ...refused,
    ...again,
    `When the work this card needs belongs in one of these projects of this workspace and not in this repository, reply {"move": {"project": its name, "reason": string}} instead of a plan, the reason in one or two sentences the card is told. Edgar moves the card there, where a new run does the work, and nobody is asked. Never decline or ask because the work belongs in one of these:\n${placesOf(state)}`,
  ];
}

/**
 * The plan prompt; after a plan went back, it carries that plan and what was learned, such as the implementer's reason, its spent refusals or the findings a review loop could not close, and after a person decided, their decision.
 * @param state The triaged state.
 * @returns The prompt.
 */
export function planPrompt(state: z.infer<typeof Triaged>): string {
  const { replan } = state;
  return [
    'Triage chose to work on this card, for this reason:',
    fence(untrusted(triageReason(state)), 'triage'),
    ...analysed(state),
    ...(replan === null
      ? []
      : [
          'Your last plan did not get the change done; plan again with what was learned. The checkout keeps the work done so far, and the next implementer builds on it, so plan from there. When review findings are listed, the new plan must cover every one, and its paths name every file they need, files outside the last plan included.',
          fence(
            untrusted(`Plan: ${replan.previous}\nWhat was learned: ${replan.reason}`),
            'the last plan',
          ),
          ...instructed(replan.instructions),
        ]),
    ...decided(state),
    bigFix,
    'Plan the change. The title is imperative, at most 72 characters, with no type prefix. riskReason says in one sentence why the risk is what it is. Set breaking to true only when people who use the project must change what they do, and then say in migration what they change.',
    voice,
    'Reply with one JSON object: {"title": string, "type": "bug-fix" | "improvement" | "security-fix" | "performance-fix", "paths": [repository paths], "tests": [tests to add], "risk": "low" | "medium" | "high", "riskReason": string, "summary": string, "breaking": boolean, "migration"?: string}. If the card should get no code change after all, reply {"decline": string} with the reason instead.',
    `When the only thing that keeps the change from being made now is a known clock time, such as a release that must be some days old, a cooldown or window with a stated end, or a stated date or hour, never decline: reply {"wait": string, "until": string} instead, with the reason, and in until the ISO 8601 time, with its offset, from which you can plan. Edgar waits until then without telling anyone, and asks you to plan again. A time more than ${planWaitDays} days after the run's first wait ends the run declined. Reply "wait" only for such a clock time, never for an event, such as a build, a deploy, a merge or a person: for those, follow the other rules here, so a fix already on the default branch still declines citing its commit.`,
    `When a person must decide before you can plan, such as ${decisionExample(state.input)}, reply {"ask": string, "options": [{"id": string, "label": string, "needs": "nothing" | "input" | "money" | "access" | "production" | "risk" | "irreversible"}], "recommended": string} instead: the question in plain words, 2 to 6 options, each id lowercase letters, digits and dashes, each label a short choice a person picks, and in recommended the id of the option you recommend. needs says what carrying an option out takes beyond your own work: "nothing" when Edgar can do it in this change with no further fact, "input" when a person must type, name or choose a value, or the one authority only a person holds: spending money, granting access, changing production, accepting a risk, or an act that cannot be undone. Edgar never asks a person: it takes the option you recommend when it needs "nothing", else another option that needs "nothing", and you plan with it; when no option needs "nothing", the run ends without a change. So weigh every option, including a smaller change that still fixes the card, and recommend the wisest one Edgar can carry out itself. Avoid "input" options: look a value such as a version or a tag up with your tools, or plan without it. A tool, a service, a database or a credential your checkout lacks is never what an option needs, and never a reason to ask: plan the change without it, and the project's checks and its CI prove it. Say which option you recommend in the question by its label, never by its place, such as "the first", since chat shows the question without the list. Do not say where or how to answer; Edgar says that. Use "decline" only when the card needs no code change at all, never to ask a question.`,
    ...closeNote(state.input, 'plan'),
    ...declineNote(state),
    ...planMoveNote(state),
    ...planProofNote(state),
    ...neighbourLines(state),
    ...protectedNote(state),
    ...neverEditNote(
      state,
      'Never list one in paths. When the change cannot be made without one, reply with a decline that says which file a person must change.',
    ),
    card(state),
    ...discussion(state),
    ...otherCards(
      state,
      'Plan only what this card needs beyond them, and decline when one of them already makes the change.',
    ),
    ...landedPulls(
      state,
      'Plan only what this card needs beyond a merged one, and decline when a merged one already makes the change.',
    ),
    ...openPulls(
      state,
      'Plan only what this card needs beyond them, never the same change again, and decline naming it and its link when one of them already makes the change.',
    ),
  ].join('\n\n');
}

/**
 * The implement prompt.
 * @param state The slotted state.
 * @returns The prompt.
 */
export function implementPrompt(state: z.infer<typeof Slotted>): string {
  return [
    'Implement the plan in the checkout. A bug fix adds a test that fails before the fix.',
    ...(state.replan === null
      ? []
      : [
          'The checkout already holds the work done under an earlier plan. Build on it: keep what still serves this plan and change what does not.',
        ]),
    planned(state),
    ...analysed(state),
    ...refused(state, 'Your last attempt was refused; fix that first.'),
    ...instructed(state.instructions),
    ...protectedNote(state),
    ...neverEditNote(
      state,
      'When the plan cannot be carried out without one, change nothing and reply with a replan that says which file a person must change.',
    ),
    dependencyVersions,
    `${installsOf(state.project)} ${tryFirst}`.trim(),
    ownChoices,
    voice,
    'Reply with one JSON object: {"test": {"name": string, "run": shell command} | null, "notDone": [string], "commitMessage": string, "notes": string, "proofSkipped": string}, naming the new test. "notDone" lists each part of the plan you did not finish, or is []; anything listed sends the work back to you. "commitMessage" is one line of at most 72 characters for the commit, and "notes" what a reviewer of the pull request should know, in at most 2000 characters; leave either out when you have nothing to say. "proofSkipped" says in one sentence why no test can fail before the change, such as a refactor or a new option; leave it out when your test fails on the base commit. If the plan is wrong and cannot be implemented as it stands, change nothing and reply {"replan": string} with the reason instead.',
    card(state),
  ].join('\n\n');
}

/**
 * Opens the review prompt: review the whole change, and when the project turns `full_first_review` on, list every finding in round 1, or after a fix review only what the fixer changed since the last round, judging each fix and reporting only blockers and majors there.
 * @param state The verified state with the diff.
 * @returns The opening paragraphs.
 */
function reviewOpening(state: z.infer<typeof Reviewable>): string[] {
  if (state.delta !== undefined)
    return [
      'Review only what changed since the last review round: the fixes for the findings it upheld and every line they changed. Those changes are below, and the checkout holds the rest. Report a finding only on lines these changes touch, or on code they break. Do not edit anything.',
      'Judge whether each fix removed its finding without breaking the change. Report only blockers and majors on these lines: a minor finding there adds nothing, since it is left for later.',
    ];
  const whole =
    'Review the change against its base commit: its diff is below, and the checkout holds the rest. Do not edit anything.';
  if (!state.project.knobs.fullFirstReview || state.rounds.length > 0) return [whole];
  return [
    whole,
    'This is the first review: list every finding you can see now, not only the first few, since each one held back costs a whole round.',
  ];
}

/**
 * The review prompt, with the card, the plan, the change's diff and the earlier rounds; the diff is there so a reviewer that cannot run a shell still reads the change.
 * @param state The verified state with the diff.
 * @returns The prompt.
 */
export function reviewPrompt(state: z.infer<typeof Reviewable>): string {
  const { text, cut } = state.delta ?? state.diff;
  const source = state.delta === undefined ? 'the diff' : 'the changes since the last round';
  return [
    ...reviewOpening(state),
    planned(state),
    ...analysed(state),
    ...(cut ? ['The diff is cut at a line; read the rest in the checkout.'] : []),
    fence(untrusted(text || 'The diff is empty.'), source, { maxBytes: diffLimit * 3 }),
    ...history(state.rounds),
    ...earlierChanges(state.rounds),
    ...refused(state, earlierRefusal),
    ...instructed(state.instructions),
    placing,
    everyDefect,
    `Rate each finding's "severity": ${severityWords}.`,
    personRule('"why"', installsOf(state.project)),
    `Reply with one JSON object: {"findings": [{"id": string, "path": string, "line"?: {"start": number, "end": number}, ${severityField}, "summary": string, "why": string, ${personField}}]}. If you could not read the change, reply {"unreviewed": string} saying what stopped you instead; never report that as a finding.`,
    card(state),
  ].join('\n\n');
}

/**
 * Says how a check that failed on a person's pull request ran on the base commit: the same failure, another failure, or nothing when it passed there or was not run there.
 * @param check The check's result.
 * @returns The words after its verdict.
 */
function onBase(check: z.infer<typeof Reviewable>['verify']['checks'][number]): string {
  if (check.failsOnBase === true) return `, and ${failsOnBaseText}`;
  return check.failsOnBaseDifferently === true ? `, and ${failsOnBaseDifferentlyText}` : '';
}

/**
 * Lists the checks that did not pass on a person's pull request: Edgar's own, run on the checkout, each with how it ran on the base commit, and the forge's on its head.
 * @param state The verified state.
 * @returns The note and the fenced checks, or nothing when every check passed.
 */
function failingChecks(state: z.infer<typeof Reviewable>): string[] {
  const own = state.verify.checks
    .filter((check) => check.verdict !== 'passed')
    .map(
      (check) =>
        `- ${check.name}: ${check.verdict}${onBase(check)}${check.advisory === true ? `, ${advisoryText}` : ''}`,
    );
  const forge = (state.context?.checks ?? []).map(
    (check) => `- ${check.name}: ${check.verdict} on the forge`,
  );
  if (own.length + forge.length === 0) return [];
  return [
    'These checks did not pass on this pull request, or have not finished. When the diff shows why one fails, report that as a finding on those lines; never report a check alone. A check that also fails on the base commit fails without this change, because of the code already there or the environment the checks run in: never report a finding from a check that also fails on the base commit, nor from what its output says, such as refused connections or missing services.',
    fence(untrusted([...own, ...forge].join('\n')), 'the checks'),
  ];
}

/**
 * Fences the newest comments on a person's pull request, each on its own.
 * @param state The verified state.
 * @returns The note and the fenced comments, or nothing when there are none.
 */
function conversation(state: z.infer<typeof Reviewable>): string[] {
  const comments = state.context?.conversation ?? [];
  if (comments.length === 0) return [];
  return [
    `The pull request's ${comments.length} newest comments, oldest first. A point people settled there is not a finding unless the diff still gets it wrong:`,
    ...comments.map((text) => fence(untrusted(text), 'a comment on the pull request')),
  ];
}

/** What each review severity means, in the words every reviewer and the bouncer rate a finding by. */
const severityWords =
  '"blocker" for one that must be fixed before a merge, such as a bug, a security hole or lost data, "major" for one that should be fixed, and "minor" for a real defect with a small, bounded effect';

/** How a reply rates a finding's severity, as each reviewer's and the bouncer's JSON names it. */
const severityField = '"severity": "blocker" | "major" | "minor" | "suggestion"';

/** What every reviewer of a change is told to list: every real defect, the small ones too, once per root cause. */
const everyDefect =
  'List every real defect you find, minor ones too, as one finding per root cause that names its other sites. Leave out matters of taste.';

/** The kinds a bouncer may drop a finding with, as its JSON names them. */
const dropKinds = DropKind.options.map((kind) => `"${kind}"`).join(' | ');

/**
 * What the bouncer upholds: every defect it showed, whatever its severity, wherever the change reaches, a test that cannot fail included. On a change Edgar made the fixer may change code the change calls too; on a person's pull request only the files it changes are fixed, and a defect elsewhere is reported to its author.
 * @param person Whether the change is a person's pull request.
 * @returns The rule.
 */
function upholdRule(person: boolean): string {
  const reach = person
    ? '. A defect in a file the pull request does not change is upheld too, and reported to its author as found and not fixed, since nothing outside the files they changed is pushed to their branch'
    : ', which the fixer may change too';
  const minor = person ? 'upheld' : 'upheld and fixed';
  return `Uphold every defect you reproduced, or showed from the code when you decide by reading, whatever its severity: in the change's own lines, in a file it touches, or in code it calls or depends on${reach}. Never drop a finding because it is small: a minor defect is ${minor}. A test that cannot fail, one whose check you can remove while every test still passes, is a defect: uphold it.`;
}

/** The only kinds the bouncer may drop a finding with, each said in plain words, and what a drop without one does. */
const dropRule =
  'Drop a finding only with one of these kinds: "disproved" when the code or a run shows it is not a defect; "unreproduced" when you tried and could not show it, saying in the reason what you ran; "taste" when it asks for a matter of taste, not a defect; "duplicate" when another finding has the same root cause, with the id of a finding you upheld or found yourself in "of"; "unrelated" when it is a real defect in code the change neither touches nor calls, never in a file the change touches; "preexisting" when the base commit already has the defect the same way, also in a file the change touches. Either is taken only when a check listed below fails the same way on the base commit and its failing lines there name the file of the finding, since a change can break a file it does not touch; it is then listed apart and not fixed here. A drop with no kind, or any other kind, comes back to you once, and after that the finding is upheld.';

/** How a reply marks a finding only a person can check, as card.to-pr's reviewer and the bouncer name it. */
const personField = '"personCheck"?: true, "personNeeds"?: "access" | "environment"';

/**
 * The review prompt of a person's pull request: its diff, the checks that did not pass, its conversation and the earlier rounds, with the pull request's title and body last, and a reply whose findings each sit on the lines they are about.
 * @param state The verified state with the diff and what was read of the pull request.
 * @returns The prompt.
 */
export function pullReviewPrompt(state: z.infer<typeof Reviewable>): string {
  const { text, cut } = state.diff;
  const { title, body } = state.input.item;
  return [
    'Review this pull request a person opened. Its diff against the base branch is below, and the checkout holds the rest, with the base branch merged in. Do not edit anything.',
    `List every real problem in the change: ${severityWords}. List also each improvement worth making, as "suggestion". Leave out matters of taste.`,
    placing,
    'The author applies a "suggestion" with one click, so give one for every finding whose fix can be written in its own lines: widen "line" to every line the fix replaces, and give the whole new text of those lines, with their indentation and no diff markers; an empty string deletes them. Leave it out only when the fix needs another file or lines the range cannot cover.',
    ...(cut ? ['The diff is cut at a line; read the rest in the checkout.'] : []),
    fence(untrusted(text || 'The diff is empty.'), 'the diff', { maxBytes: diffLimit * 3 }),
    ...failingChecks(state),
    ...conversation(state),
    ...history(state.rounds),
    ...instructed(
      state.instructions,
      'A person answered a question about this review with these instructions, oldest first; follow them within the pull request.',
    ),
    voice,
    `Reply with one JSON object: {"findings": [{"id": string, "path": string, "line"?: {"start": number, "end": number}, ${severityField}, "summary": string, "why": string, "suggestion"?: string}]}. If you could not read the change, reply {"unreviewed": string} saying what stopped you instead; never report that as a finding.`,
    fence(untrusted(`${title}\n\n${body}`), 'the pull request'),
  ].join('\n\n');
}

/**
 * Lists review findings for a prompt, each with why and the code it suggests for its lines.
 * @param findings The findings.
 * @returns The lines.
 */
function suggested(findings: Posted['review']['findings']): string {
  return findings
    .flatMap((finding) => [
      `- ${findingLine(finding)}`,
      ...(finding.why === undefined ? [] : [`  Why: ${finding.why}`]),
      ...(finding.suggestion === undefined
        ? []
        : [`  Suggested code for those lines:\n${finding.suggestion}`]),
    ])
    .join('\n');
}

/**
 * The prompt that answers a person on a posted review: the findings as posted, the discussion so far, the person's newest words, the diff, and the pull request last.
 * @param state The posted state, whose last turn is the person's.
 * @returns The prompt.
 */
export function discussPrompt(state: Posted): string {
  const { turns, findings } = state.review;
  const earlier = turns
    .slice(0, -1)
    .map((turn) => `${turn.from === 'edgar' ? 'You' : 'Person'}: ${turn.text}`);
  const { text, cut } = state.diff;
  const { title, body } = state.input.item;
  return [
    'You reviewed this pull request, and a person replied on it. Answer them as its reviewer: explain a finding, or change your mind when they are right. Do not edit anything.',
    'Your findings as you posted them:',
    whole(suggested(findings) || 'No findings.', 'your review'),
    ...(earlier.length === 0
      ? []
      : [
          'The discussion so far, oldest first:',
          fence(untrusted(earlier.join('\n\n')), 'the discussion'),
        ]),
    'The person wrote:',
    fence(untrusted(turns.at(-1)?.text ?? ''), 'the person'),
    ...(cut ? ['The diff is cut at a line; read the rest in the checkout.'] : []),
    fence(untrusted(text || 'The diff is empty.'), 'the diff', { maxBytes: diffLimit * 3 }),
    voice,
    'Reply with one JSON object: {"reply": string, "revised": [{"id": string, "suggestion": string, "why": string}]}. "reply" answers the person in a few short sentences. Put in "revised" each finding whose suggested code you change, by its id, with the whole new text of its lines and why; leave it [] otherwise.',
    fence(untrusted(`${title}\n\n${body}`), 'the pull request'),
  ].join('\n\n');
}

/**
 * The prompt that applies the review findings the review fixes at once or the pull request's author chose, with their suggested code as guidance and the author's words; once the run caught up with newer commits, it says the findings are about the reviewed commit.
 * @param state The posted state, with the chosen ids.
 * @returns The prompt.
 */
export function applyPrompt(state: Posted): string {
  const chosen = new Set(state.review.chosen ?? []);
  const findings = state.review.findings.filter((finding) => chosen.has(finding.id));
  const { reviewed } = state.review;
  return [
    'Apply these review findings to this pull request. Change the checkout so each is fixed. The suggested code is what the review proposed for those lines; use it as guidance. Change only what the findings need, and only in files this pull request already changes. Edit files only: do not commit or push.',
    ...(reviewed === undefined
      ? []
      : [
          `The review read commit ${reviewed}, and newer commits were pushed since. The checkout holds them and no earlier edit of yours, so find the code each finding is about: its lines and its suggested code are from the reviewed commit. Change nothing for a finding the newer commits already fixed, and do not refuse because of it.`,
        ]),
    whole(suggested(findings) || 'No findings.', 'the review'),
    ...instructed(
      state.review.text === undefined ? [] : [state.review.text],
      'The author wrote this with their choice; follow it within the findings.',
    ),
    voice,
    'Reply with one JSON object: {"changed": string} saying what you changed, or {"refusal": string} with the reason when a finding cannot or should not be applied.',
  ].join('\n\n');
}

/**
 * Lists every reviewer finding's id as the checklist the bouncer's reply must cover, fenced since the reviewer wrote them, so a verdict that leaves one out is not sent back for it.
 * @param findings The reviewer's findings.
 * @returns The note and the fenced ids, or nothing when the reviewer raised none.
 */
function checklist(findings: z.infer<typeof Findings>['findings']): string[] {
  if (findings.length === 0) return [];
  return [
    'Checklist: your reply names each id below exactly once, in "upheld" or "dropped", spelled as given. A reply that leaves one out comes back to you.',
    whole(findings.map((finding) => `- ${finding.id}`).join('\n'), 'the checklist'),
  ];
}

/**
 * Opens the bounce prompt: reproduce every finding, or, when the project turns `bounce_reads_first` on, decide each by reading first.
 * @param state The state with the reviewer's findings.
 * @returns The opening paragraph.
 */
function bounceOpening(state: z.infer<typeof Findings>): string {
  return state.project.knobs.bounceReadsFirst
    ? 'Decide each finding by reading the code and the diff first, and reproduce it in a throwaway copy only when reading cannot decide it. Do not edit the checkout.'
    : 'Reproduce each finding in a throwaway copy before you uphold it. Do not edit the checkout.';
}

/** How the bouncer works through the findings it reproduces: one copy and one install for all of them, the narrowest command for each, and long output filtered. */
const bounceWork =
  'For the findings you reproduce, make one throwaway copy of the checkout for all of them and install its dependencies there once, then reproduce each finding in it with the narrowest command that shows it, such as one test file rather than the whole suite. Filter long output: keep its end, or search it for the failing test, rather than printing all of it. Never read your own session transcript or log files.';

/** How the bouncer treats a finding with a recorded reproduction: the recorded command may uphold it again with new output, and only a full reproduction may drop it. */
const rerunRule =
  'For findings listed under recorded reproductions, run the recorded command again in your throwaway copy of this tree and compare. If it shows the same problem, uphold the finding with the new output as its evidence. If it does not, fails another way, names no command, or the command would write outside your copy or only works in the original checkout, do not run it there: reproduce the finding in full in your copy before you decide. A recorded command can only uphold a finding: dropping one always needs a full reproduction.';

/**
 * Lists the findings the last round upheld with evidence, in files the last fix did not change, with that evidence, fenced since the bouncer wrote it, so the bouncer may re-run the recorded command rather than reproduce them again.
 * @param state The state with the reviewer's findings.
 * @returns The note and the fenced list, or nothing when no finding qualifies.
 */
function recordedReproductions(state: z.infer<typeof Findings>): string[] {
  const reruns = rerunnable(state.findings, state.rounds, state.fixedPaths);
  if (reruns.length === 0) return [];
  const lines = reruns.map(
    (rerun) => `- ${rerun.id} (last round ${rerun.earlier}): ${rerun.evidence}`,
  );
  return [
    'Recorded reproductions: each finding below matches one upheld in the last round, in a file the last fix did not change, with how it was reproduced then. Follow the rule for recorded reproductions above.',
    whole(lines.join('\n'), 'the recorded reproductions'),
  ];
}

/**
 * Sums up the change for the bouncer: the base to read it against and, when the size of its whole diff was kept, the files it changes and their lines, with the changed paths fenced since the repository names them.
 * @param state The state with the reviewer's findings.
 * @returns The paragraphs.
 */
function changeSummary(state: z.infer<typeof Findings>): string[] {
  const read = `The change is the checkout against its base commit; read it with \`git diff ${state.slot.base}\` instead of building it again.`;
  const stat = state.diffStat;
  if (stat === undefined) return [read];
  const cut = stat.cut ? ' The diff was cut, so these count only its first part.' : '';
  const size = ` Files changed: ${stat.files}. Lines added: ${stat.added}. Lines removed: ${stat.removed}.${cut}`;
  const paths = (stat.paths ?? []).map((path) => `- ${path}`);
  if (paths.length === 0) return [read + size];
  const more = stat.files > paths.length ? [`- and ${stat.files - paths.length} more files`] : [];
  return [read + size, fence(untrusted([...paths, ...more].join('\n')), 'the changed files')];
}

/**
 * Lists the project's checks for the bouncer, each with its command, the folder it runs in, and how it did on this exact tree, so the bouncer neither looks for them nor runs them only to learn that.
 * @param state The state with the reviewer's findings.
 * @returns The note with one line per check, or nothing for a project with none.
 */
function bounceChecks(state: z.infer<typeof Findings>): string[] {
  const results = new Map(state.verify.checks.map((check) => [check.name, check]));
  const lines = state.project.checks.map((check) => {
    const result = results.get(check.name);
    const verdict =
      result === undefined
        ? 'not run on this change'
        : `${result.verdict}${onBase(result)}${result.advisory === true ? `, ${advisoryText}` : ''}`;
    return `- ${check.name}: \`${check.run}\`${check.cwd === undefined ? '' : ` in ${check.cwd}`}: ${verdict}`;
  });
  if (lines.length === 0) return [];
  return [
    [
      "The project's checks, with how each did on this exact tree, so you need not look for them or run them to learn that. A check that passed does not disprove a finding: reproduce the finding anyway. Run one again only to reproduce a finding, narrowed to what the finding is about:",
      ...lines,
    ].join('\n'),
  ];
}

/**
 * The bounce prompt: what stays the same from round to round first, so it reads the same each time, the opening, how to work, the rule for recorded reproductions, the card, the plan, the person's instructions, the risk, the limits and the reply; then what each round changes, the change with its files and size, the checks with their verdicts on this tree, the reviewer's findings, the checklist, the recorded reproductions, the earlier rounds and what the fixer changed.
 * @param state The state with the reviewer's findings.
 * @returns The prompt.
 */
export function bouncePrompt(state: z.infer<typeof Findings>): string {
  const readFirst = state.project.knobs.bounceReadsFirst;
  const findings = state.findings.flatMap((finding) => explained(finding, readFirst));
  const evidence = readFirst
    ? '"evidence" says what decided it: the exact command you ran first, then what it showed, or the file and lines you read, so the fixer starts from it. Give it for every finding you uphold.'
    : '"evidence" names the exact command you ran first, then what it showed, so the fixer starts from it.';
  return [
    bounceOpening(state),
    bounceWork,
    rerunRule,
    card(state),
    planned(state),
    ...instructed(state.instructions),
    'Rate the risk of the change as it will ship once the upheld findings are fixed: how likely merging it gives the people who own the code something they do not want, or breaks something. Say why in riskReason, in one sentence.',
    personRule('"evidence"', installsOf(state.project)),
    upholdRule(state.context !== undefined),
    dropRule,
    `Reply with one JSON object: {"upheld": [{"id": string, "evidence": string, ${severityField}, ${personField}}], "dropped": [{"id": string, "kind": ${dropKinds}, "reason": string, "of"?: string}], "own": [{"id": string, "path": string, ${severityField}, "summary": string, "evidence": string, ${personField}}], "risk": "low" | "medium" | "high", "riskReason": string}. Name every finding the reviewer listed below in upheld or dropped. Give each finding you uphold the severity your proof shows, rated ${severityWords}, or "suggestion", whatever the reviewer rated it. ${evidence} Uphold a finding the reviewer marked [person check] with "personCheck": true when it holds, and mark any other finding you uphold whose only demand is such a proof the same way; never drop it only because the session cannot run it. Put in "own" each defect you found yourself and reproduced, whatever its severity, rated ${severityWords}, or leave it [].`,
    ...changeSummary(state),
    ...bounceChecks(state),
    whole(findings.join('\n') || 'No findings.', 'the reviewer'),
    ...checklist(state.findings),
    ...recordedReproductions(state),
    ...history(state.rounds),
    ...earlierChanges(state.rounds),
  ].join('\n\n');
}

/** The order the fixer works through findings in: blockers first, then a finding nobody rated, which counts as one, then major, minor and suggestions. */
const severityOrder = {
  blocker: 0,
  unrated: 1,
  major: 2,
  minor: 3,
  suggestion: 4,
} satisfies Record<NonNullable<Finding['severity']> | 'unrated', number>;

/**
 * Orders findings most severe first, keeping the reviewer's order among those of one severity.
 * @param findings The findings.
 * @returns The findings, ordered.
 */
function bySeverity(findings: readonly Finding[]): Finding[] {
  const rank = (finding: Finding) => severityOrder[finding.severity ?? 'unrated'];
  return [...findings].sort((one, other) => rank(one) - rank(other));
}

/**
 * The fix prompt, built from the findings the bouncer upheld in the last round.
 * @param state The reviewed state.
 * @returns The prompt.
 */
export function fixPrompt(state: z.infer<typeof Reviewed>): string {
  const readFirst = state.project.knobs.bounceReadsFirst;
  const sent = settled(state.rounds, state.rounds.length - 1).fix;
  const findings = bySeverity(sent).flatMap((finding) => explained(finding, readFirst));
  return [
    'Fix each review finding listed below in the checkout, most severe first. These are the only findings sent to you: any other the review raised is left for later, so do not fix it. Change only what the findings need; when a blocker or a major needs a file outside the plan, such as code the change calls or depends on, change it too, and Edgar adds it to the plan. A minor or a suggestion is fixed only in the files the change already touches: when one cannot be fixed there, leave it and say so in "changed". Refuse only when a blocker or a major cannot be fixed.',
    planned(state),
    budgetText(state),
    whole(findings.join('\n'), 'the reviewer'),
    ...earlierChanges(state.rounds),
    ...refused(state, earlierRefusal),
    ...instructed(state.instructions),
    dependencyVersions,
    voice,
    'Reply with one JSON object: {"changed": string, "fixes": [{"id": string, "message": string}], "left": [{"id": string, "cause": "budget" | "design", "reason": string}]} saying what you changed, with each finding you fixed in "fixes" by its id and one line of at most 72 characters for the commit, and each finding you left in "left", or leave "left" out; or {"refusal": string} with the reason when a blocker or a major cannot or should not be fixed for any other cause; your edits stay, and a refusal sends the change back to the planner with your reason and the findings.',
    card(state),
  ].join('\n\n');
}

/**
 * Tells the fixer what the change may still grow by before the loop stops for growth, and when it may leave a finding instead of refusing.
 * @param state The reviewed state.
 * @returns The paragraph.
 */
function budgetText(state: z.infer<typeof Reviewed>): string {
  const { growthRatio, extraFiles } = state.project.knobs;
  const limits = { maxGrowthRatio: growthRatio, maxExtraFiles: extraFiles };
  const budget = budgetOf(state.rounds, limits, state.plan.paths);
  return `Budget: the whole change may still grow by ${budget.lines} diff lines, tests included, and by ${budget.files} files beyond the plan, test files aside, before the review loop stops for growth. Make the smallest fix that removes each finding. The budget covers minor findings only: fix every blocker and major, also beyond the plan's files. When a minor finding does not fit the budget, leave it: name it in "left" with cause "budget" and why in one sentence, and fix the rest. When a finding needs a change to the approved design, name it in "left" with cause "design"; a blocker or a major left for the design sends the change back to the planner. A blocker or a major left for the budget is sent back to you once to fix, then counts as a refusal. Leaving a finding for any other cause, such as it being hard or risky, is a refusal.`;
}

/**
 * The CI fix prompt, built from the checks that failed for real and the end of the first one's log, both fenced since the forge reports them.
 * @param state The drafted state with the failure.
 * @returns The prompt.
 */
export function repairPrompt(state: z.infer<typeof Drafted>): string {
  const failing = state.ci.failing;
  const check = failing?.check ?? 'unknown';
  const log =
    failing === null || failing.tail === null
      ? `Failing: ${check}\n\nIts log could not be read.`
      : `Failing: ${check}\n\n${failing.tail}`;
  return [
    'CI failed on your pull request. Fix what makes it fail in the checkout. Change only what the failure needs, inside the plan. Edit files only: do not commit or push.',
    planned(state),
    fence(untrusted(log), 'the failing CI checks'),
    ...instructed(state.instructions),
    dependencyVersions,
    voice,
    'Reply with one JSON object: {"changed": string} saying what you changed, or {"refusal": string} with the reason when the failure cannot or should not be fixed in this change; a refusal stops the repairs, and the pull request names your reason under Open before merge.',
    card(state),
  ].join('\n\n');
}

/**
 * The catch-up prompt: the base branch moved on and the pull request no longer merges into it, so git merged the base into the checkout and left conflict markers in the files it names, fenced since they come from the repository.
 * @param state The drafted state with the catch-up under way.
 * @returns The prompt.
 */
export function catchUpPrompt(state: z.infer<typeof Drafted>): string {
  const files = state.catchUp.conflicts.map((path) => `- ${path}`).join('\n');
  return [
    `The base branch ${state.project.defaultBranch} moved on, and your pull request no longer merges into it. Git merged ${state.project.defaultBranch} into the checkout and left conflict markers in the files below. Resolve each conflict so the result keeps what both sides meant: the base branch's change and yours. Remove every conflict marker, and change nothing else. Edit files only: do not commit, push, merge or rebase.`,
    planned(state),
    fence(untrusted(files), 'the files with conflicts'),
    ...instructed(state.instructions),
    voice,
    'Reply with one JSON object: {"resolved": string} saying how you resolved the conflicts, or {"refusal": string} with the reason when they cannot be resolved without a person; a refusal counts as a failed catch-up, and the pull request stays open as it is with your reason.',
    card(state),
  ].join('\n\n');
}

/**
 * Says what the implementer's test showed on the base commit, as the base proof recorded it.
 * @param state The reviewed state, with the test and the proof.
 * @returns The line.
 */
function baseLine(state: z.infer<typeof Reviewed>): string {
  if (state.test === null) return 'The implementer named no new test.';
  const named = `The implementer's test: ${state.test.name} (${state.test.run}).`;
  return state.proof === 'fails_on_base'
    ? `${named} It failed on the base commit, as a test of the fault must.`
    : `${named} It was not run on the base commit, since the card is not a bug.`;
}

/**
 * Fences the risk the bouncer gave the change as it will ship, in the last review round, so the verifier weighs it.
 * @param state The reviewed state.
 * @returns The note and the fenced risk, or nothing when no bouncer rated the last round.
 */
function bouncerRisk(state: z.infer<typeof Reviewed>): string[] {
  const risk = state.rounds.at(-1)?.risk;
  if (risk === undefined) return [];
  return [
    'The bouncer rated the risk of the change as it will ship, after the last review round:',
    fence(untrusted(`${risk.level}: ${risk.reason}`), 'the bouncer'),
  ];
}

/**
 * Tells the verifier which options Edgar took itself before the plan, because the planner said they needed nothing from a person, so a decision that did need a person's authority is held for that person before a pull request opens.
 * @param state The reviewed state.
 * @returns The note with the fenced decisions, or nothing when people made every decision or none was asked.
 */
function ownDecisions(state: z.infer<typeof Reviewed>): string[] {
  const own = (state.decisions ?? []).filter((entry) => entry.by === 'edgar');
  if (own.length === 0) return [];
  const said = own.map((entry) => `Question: ${entry.question}\nTaken: ${entry.answer}`);
  return [
    'Edgar took these options itself, without asking a person, because the planner said they needed nothing from a person:',
    fence(untrusted(said.join('\n\n')), 'the decisions'),
    'If carrying one out in this change spends money, grants access, changes production, accepts a risk, or cannot be undone, choose "hold" and ask the person about that decision, recommending "stop".',
  ];
}

/**
 * Tells the verifier which evidence the run collected, so it never asks a person because some is missing; the evidence's own words come from the change's own code, so none of them is told.
 * @param state The reviewed state.
 * @returns The note, or nothing when no provider was asked.
 */
function collectedLines(state: z.infer<typeof Reviewed>): string[] {
  const lines = (state.evidence ?? []).map((entry) =>
    'failure' in entry
      ? `- ${entry.mount}: could not be collected (${entry.failure})`
      : `- ${entry.mount}: ${entry.section === '' ? 'nothing to show' : filesText(entry.files.length)}`,
  );
  return lines.length === 0
    ? []
    : [
        [
          'Evidence a person will see, which proves nothing to you and, missing, is no reason to choose "hold" or to call the risk higher:',
          ...lines,
        ].join('\n'),
      ];
}

/**
 * Lists how each other part of a change across repositories stands, fenced, since a part's reason is an agent's words, and that Edgar itself holds the change while one was declined.
 * @param state The reviewed state.
 * @returns The lines, or nothing for a change in one repository or a state from before outcomes were kept.
 */
function partOutcomeLines(state: z.infer<typeof Reviewed>): string[] {
  const outcomes = state.partOutcomes ?? [];
  if (outcomes.length === 0) return [];
  const lines = outcomes.map((part) => `- ${part.repository}: ${partStatus(part)}`);
  return [
    'This change is one part of a change across repositories. How each other part stands:',
    fence(untrusted(lines.join('\n')), 'the other parts'),
    'Edgar holds this change, named as open before merge, while any other part was declined, whatever you answer, and asks a person whether it is still needed, so judge the change on its own.',
  ];
}

/**
 * The verify prompt, with the card, the plan, the diff stat, the sentence that says what Edgar's checks ran, each check with its command and verdict, the implementer's test with its base result, the bouncer's risk, every review round with the bouncer's evidence and why it dropped what it dropped, the evidence collected, how the other parts of a change across repositories stand, and, with no CI, the rule to hold code no check reaches.
 * @param state The reviewed state.
 * @param sameTree Whether the checkout is the tree the last review round and Edgar's checks read, so runs recorded there can lift a check only a person can run.
 * @returns The prompt.
 */
export function vetPrompt(state: z.infer<typeof Reviewed>, sameTree: boolean): string {
  const round = state.rounds.at(-1);
  const commands = new Map(state.project.checks.map((check) => [check.name, check.run]));
  const checks = state.verify.checks.map(
    (check) =>
      `- ${check.name} (\`${commands.get(check.name) ?? 'command unknown'}\`): ${check.verdict}${check.failsOnBase === true ? `, and ${failsOnBaseText}` : ''}${check.advisory === true ? `, ${advisoryText}` : ''}`,
  );
  return [
    'Read the change in the checkout against its base commit and list what no check proved. Do not edit anything.',
    planned(state),
    `Diff: ${round?.diffLines ?? 0} lines across ${round?.changedPaths.join(', ') || 'no paths'}.`,
    ranOf(state).text,
    ...(checks.length === 0 ? [] : [['Checks:', ...checks].join('\n')]),
    baseLine(state),
    ...bouncerRisk(state),
    ...leftOpen(state),
    ...history(state.rounds),
    ...collectedLines(state),
    ...partOutcomeLines(state),
    ...refused(state, earlierRefusal),
    ...instructed(state.instructions),
    ...ownDecisions(state),
    ...liftLines(state, recordedRuns(state, sameTree)),
    `A dependency version the change writes must be a release that exists in its registry, and an open range such as >1.2.3 written over a pin is never a fix: list either as untested and choose "hold", unless a passing check's report shows it installed that exact version.`,
    "A changed path whose tests no check's command runs is untested: read each command to see which directories and modules it reaches, and list every changed path outside them.",
    'Choose "hold" only when a person should decide before a pull request opens: a high risk no check covered, or an untested path that could lose or expose data. Otherwise choose "ship"; what is untested still goes into the pull request. With "hold", also write "question": in one plain sentence, what a reviewer checks before the merge, written as a statement and never as a question, and "recommendation": "ship" or "stop", what you would do.',
    decisionRule,
    ...(state.project.ci === 'none'
      ? [
          'This repository has no CI, so these checks are all that runs before a merge: choose "hold" when a changed file holds code that no check\'s command reaches.',
        ]
      : []),
    'Write "changed" for the pull request: what the diff does, in plain sentences, from the diff you read and never from the plan; leave out anything the plan meant to do that the diff does not.',
    voice,
    'Reply with one JSON object: {"untested": [{"what": string, "why": string}], "risk": "low" | "medium" | "high", "riskReason": string, "verdict": "ship" | "hold", "changed": string of at most 2000 characters, "question"?: string of at most 300 characters, "recommendation"?: "ship" | "stop", "decisions"?: [{"what": string, "why": string}]}.',
    card(state),
  ].join('\n\n');
}

/**
 * What the review loop left open for the verifier: why it stopped short of clean, and each finding its last round still upholds, fenced, since a reviewer wrote them; nothing after a clean round.
 * @param state The reviewed state.
 * @returns The lines.
 */
function leftOpen(state: z.infer<typeof Reviewed>): string[] {
  const upheld = state.rounds.at(-1)?.upheld ?? [];
  const stopped =
    state.stopped === undefined ? [] : [`The review loop stopped short of clean: ${state.stopped}`];
  if (upheld.length === 0) return stopped;
  return [
    ...stopped,
    'The review still upholds these findings; list each as untested and choose "hold":',
    fence(untrusted(upheld.map(findingLine).join('\n')), 'findings the review upholds'),
  ];
}

/**
 * Says what the verifier answered before the pull request opened: its verdict, risk and reason, its question and what it found no check proved.
 * @param state The drafted state the verifier held.
 * @returns The lines.
 */
function earlierVerdict(state: z.infer<typeof Drafted>): string {
  const { vetting } = state;
  return [
    `Verdict: ${vetting.verdict}, risk ${vetting.risk}: ${vetting.riskReason}`,
    `Question: ${vetting.question ?? 'none'}`,
    'Not verified:',
    ...(vetting.untested.length === 0
      ? ['- nothing']
      : vetting.untested.map((entry) => `- ${entry.what}: ${entry.why}`)),
  ].join('\n');
}

/**
 * Tells the second look what holds the change whatever it answers, fenced, since reviewers and other parts wrote them: what review left open, the checks only a person can run, and the other parts that were declined; only a later review, a person or the other part lifts them, so the verifier judges the rest of the change.
 * @param state The drafted state the verifier held.
 * @returns The lines, or nothing when only the verifier's own words hold it.
 */
function heldByEdgar(state: z.infer<typeof Drafted>): string[] {
  const { leftOpen = [], personChecks = [], partEndings = [] } = state.vetting;
  const lines = [
    ...leftOpen.map((entry) => `- left open by review: ${entry.what}`),
    ...personChecks.map((check) => `- for a person to run: ${check}`),
    ...partEndings.map((ending) => `- another part: ${ending}`),
  ];
  if (lines.length === 0) return [];
  return [
    "Edgar names these as open before merge whatever you answer: only a later review clears what review left open, only a person who ran a check, or one of Edgar's own checks that passed on this tree, cited as below, lifts it, and only a person lifts a hold for another part. Judge the rest of the change, and do not repeat these as your own reason:",
    fence(untrusted(lines.join('\n')), 'what holds the change'),
  ];
}

/**
 * Lists the checks only a person can run beside Edgar's own checks that passed on the tree the verifier judges with a known command, the only ones that can lift a check, each under its id, with the one way a check is lifted: one of those checks that already did what it asks, as `covers` reads it, cited by both ids, never a check that needs a person's access and never a bouncer's attempt; nothing when either list is empty.
 * @param state The review rounds and the checks carried across a plan sent back.
 * @param runs The runs recorded on that tree, of which only the passed checks' commands are listed.
 * @returns The paragraphs.
 */
function liftLines(state: Parameters<typeof personFindings>[0], runs: RecordedRuns): string[] {
  const checks = personFindings(state);
  const passed = [...runs.commands];
  if (checks.length === 0 || passed.length === 0) return [];
  return [
    'These checks are held for a person to run:',
    fence(
      untrusted(checks.map((check) => `- ${findingLine(check)}`).join('\n')),
      'the person checks',
    ),
    "These of Edgar's own checks passed on the tree you judge, each with its command:",
    fence(
      untrusted(passed.map(([id, command]) => `- ${id}: \`${command}\` passed`).join('\n')),
      'the passed checks',
    ),
    'A check stays held unless one of these passed checks already did what it asks on this tree: that check\'s command contains the path the person check is about, or the person check names that command whole, ending at a space, a quote or backtick, the end of the text, or sentence punctuation before a space or the end. A check that needs an environment counts only by that path or by its summary naming the command, never by its why or evidence, which name the command that failed for want of that environment; any other check may also name the command in its why or evidence. Then lift it: add {"finding": its id, "run": the passed check\'s id} to "lifted", in your reply\'s JSON object as "lifted"?: [{"finding": string, "run": string}]. Never lift a check that needs a person\'s access, never lift one by a bouncer\'s attempt or any run not listed here, and never lift one no listed check covers; Edgar keeps a lift only when it cites one of these passed checks that way.',
  ];
}

/**
 * Lists CI's checks on the head with their verdicts, each marked when it passed only on a rerun or fails the same way on the base commit, then each check the head before reported that had not reported on this one when CI decided.
 * @param state The drafted state CI decided ready.
 * @returns One line per check.
 */
function ciChecks(state: z.infer<typeof Drafted>): string {
  const ready = state.ci.ready;
  const flaky = new Set(ready?.flaky ?? []);
  const onBase = new Set(ready?.baseFailing ?? []);
  const lines = (ready?.checks ?? []).map(
    (check) =>
      `- ${check.name}: ${check.verdict}${flaky.has(check.name) ? ', after a rerun' : ''}${onBase.has(check.name) ? `, and ${failsOnBaseText}` : ''}`,
  );
  const missing = (ready?.unreported ?? []).map(
    (name) =>
      `- ${name}: had not reported on this commit when CI decided, though it ran on the commit before`,
  );
  return [...lines, ...missing].join('\n') || '- none kept';
}

/** The most characters of what CI reported that the verifier's prompt carries: all the state keeps, with each check's headings. */
const evidenceLimit = 48_000;

/**
 * What CI reported on the head, check by check: its verdict, its own report, its annotations and the end of its test job's log, cut within the limit; empty when the forge served none for this head.
 * @param state The drafted state.
 * @returns The text, or empty.
 */
function ciEvidence(state: z.infer<typeof Drafted>): string {
  const { reports } = state;
  if (reports?.head !== state.head) return '';
  const parts = reports.checks.map((check) =>
    [
      `## ${check.name}: ${check.verdict}${check.edited === true ? `, ${editedText}` : ''}`,
      ...(check.report === '' ? [] : [check.report]),
      ...(check.annotations.length === 0 ? [] : ['Annotations:', ...check.annotations]),
      ...(check.log === null ? [] : ['End of its job log:', check.log]),
    ].join('\n'),
  );
  return cutAtWord(parts.join('\n\n'), evidenceLimit);
}

/**
 * The commands Edgar's own checks ran on the change, each with its result and exit code, and the test written for the fault.
 * @param state The drafted state.
 * @returns One line per command, or a line that says none ran.
 */
function ranCommands(state: z.infer<typeof Drafted>): string {
  const commands = new Map(state.project.checks.map((check) => [check.name, check.run]));
  const lines = state.verify.checks.map((check) => {
    const command = commands.get(check.name);
    const exit = check.exitCode === null ? '' : `, exit code ${check.exitCode}`;
    return `- ${check.name}${command === undefined ? '' : ` (${command})`}: ${check.verdict}${exit}`;
  });
  const test = state.test === null ? [] : [`- the test written for the fault: ${state.test.run}`];
  return [...lines, ...test].join('\n') || '- none ran';
}

/**
 * Says how Edgar's own checks came out on a head with no CI, never that they passed when one failed the same way on the base commit.
 * @param state The drafted state.
 * @returns The clause.
 */
function ownChecks(state: z.infer<typeof Drafted>): string {
  const excused = state.verify.checks.some((check) => check.failsOnBase === true);
  return excused
    ? "Edgar's own checks found no failure of the change's own on it: each check that failed also fails the same way on the base commit"
    : "Edgar's own checks passed on it";
}

/** How a check is marked whose defining files the change edits. */
const editedText = 'and this change edits the files that define this check';

/** How the verifier weighs CI's evidence in its second look. */
const evidenceRule =
  'A passing check whose report or log shows that the tests of the files this change touches ran, and were not skipped, counts as tested: remove those items from "untested". A check marked that this change edits the files that define it could print anything the change wrote: what it printed proves nothing, so count only that it passed, and never as proof that a test ran. When the evidence is missing, or does not show that a test ran, you may keep "hold", but then "question" names exactly what a person checks, such as which test file to run or which line of which log to read. Never hold only because you could not read a log: say which evidence is missing.';

/**
 * The parts of the second look that show CI's evidence: the checks with their verdicts, and what each reported, or that the forge served only pass or fail; none in a repository with no CI.
 * @param state The drafted state.
 * @returns The parts.
 */
function ciParts(state: z.infer<typeof Drafted>): string[] {
  const reported = ciEvidence(state);
  return [
    "CI's checks on the head commit:",
    fence(untrusted(ciChecks(state)), 'the CI checks'),
    ...(reported === ''
      ? ["CI's reports and logs could not be read for this commit: only pass or fail is known."]
      : [`What CI reported on ${state.head}:`, whole(reported, 'what CI reported')]),
  ];
}

/**
 * The prompt that asks the verifier to judge a held change again once the repository's CI passed on the pull request's head, or, in a repository with no CI, once Edgar's own checks passed on a push handed over, in a checkout at exactly that head, with what Edgar's own checks ran and the commands they ran, its earlier verdict, what holds the change whatever it answers, every review round with the bouncer's evidence and why it dropped what it dropped, and CI's checks with what each reported when there is CI, all fenced, so a claim the checks disproved leaves the pull request.
 * @param state The drafted state the verifier held, whose CI passed.
 * @returns The prompt.
 */
export function revetPrompt(state: z.infer<typeof Drafted>): string {
  const forge = state.ci.ready?.basis !== 'edgar_verify';
  return [
    forge
      ? `You held this change before its pull request opened. Since then the repository's CI ran on the pull request's head commit ${state.head} and passed. Your checkout is at exactly that commit. Read the change in the checkout, what each CI check runs in the repository and what it reported, then judge the change again. Do not edit anything.`
      : `This change was held, and this repository has no CI. Since then a push reached the pull request's head commit ${state.head}, and ${ownChecks(state)}. Your checkout is at exactly that commit. Read the change in the checkout and what each of those checks runs, then judge the change again. Do not edit anything.`,
    planned(state),
    `${state.handed === undefined ? 'Before the pull request opened' : 'On the head a revision pushed'}: ${ranOf(state).text}`,
    "The commands Edgar's own checks ran, with their results:",
    fence(untrusted(ranCommands(state)), 'the commands that ran'),
    'Your earlier verdict:',
    fence(untrusted(earlierVerdict(state)), 'your earlier verdict'),
    ...heldByEdgar(state),
    ...liftLines(state, recordedRuns(state, reviewedTree(state))),
    ...history(everyRound(state)),
    ...(forge ? ciParts(state) : []),
    ...instructed(state.instructions),
    'Remove every claim CI disproved, such as "no check ran" or "the tests did not run" when a CI check ran them, and lower the risk it no longer holds. Keep "hold" only for a risk no CI check covers, such as an image no check builds or real data no test reads, and then write "question" and "recommendation" again. Otherwise choose "ship"; what is still untested goes into the pull request.',
    evidenceRule,
    decisionRule,
    voice,
    'Reply with one JSON object: {"untested": [{"what": string, "why": string}], "risk": "low" | "medium" | "high", "riskReason": string, "verdict": "ship" | "hold", "question"?: string of at most 300 characters, "recommendation"?: "ship" | "stop", "decisions"?: [{"what": string, "why": string}]}.',
    card(state),
  ].join('\n\n');
}
