import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  approvalQuestion,
  holdQuestion,
  outsideText,
  ranOf,
  stoppedText,
  withEvidence,
  type Asking,
  cutAtWord,
} from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  type Finding,
  HoldOption,
  Reviewed,
  Vetted,
  Vetting,
  type Halt,
  type HoldAnswer,
} from '../shared/state';
import {
  blocking,
  outsideFindings,
  personFindings,
  recordedRuns,
  type RecordedRuns,
  leftOf,
  openOf,
} from '../verdicts/review';
import { halted, moved } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { advised, ask, heard, optionsOf } from './questions';

/** The fields of a verdict only Edgar sets, never the verifier's reply. */
const edgarOnly = {
  leftOpen: true,
  unjudged: true,
  personChecks: true,
  partEndings: true,
} as const;

/** A ship or a hold as the verifier words them: a hold also names what a person reviewing the draft must check, as a question, and the answer it recommends. */
const VetAnswer = z.discriminatedUnion('verdict', [
  Vetting.omit(edgarOnly).extend({ verdict: z.literal('ship') }),
  Vetting.omit(edgarOnly).extend({
    verdict: z.literal('hold'),
    question: Vetting.shape.question.unwrap(),
    recommendation: HoldOption,
  }),
]);

/** What the verifier must answer, so a hold without its question and recommendation goes back to the verifier. A hold that lists nothing untested beside choices between behaviours it decided rests only on those decisions, which are never a person's, so it is read as ship. */
export const VetReply = VetAnswer.transform(decided);

/**
 * Reads a hold that rests only on decisions the verifier made as ship, without its question and recommendation.
 * @param reply The verifier's reply.
 * @returns The reply, or the ship it means.
 */
function decided(reply: z.infer<typeof VetAnswer>): z.infer<typeof VetAnswer> {
  if (reply.verdict === 'ship' || reply.untested.length > 0) return reply;
  if ((reply.decisions ?? []).length === 0) return reply;
  const { question: _question, recommendation: _recommendation, ...rest } = reply;
  return { ...rest, verdict: 'ship' };
}

/**
 * Keeps only the lifts of a verdict that cite a check of Edgar's own that passed on the tree it judged and covers the check only a person can run that it lifts, as `covers` says, so such a check is lifted by evidence, never by the verifier's word alone, nor by the bouncer's own failed attempt at it.
 * @param vetting The verdict.
 * @param runs The runs recorded on that tree, with the passed checks' commands and the checks only a person can run.
 * @returns The verdict with the lifts it may keep.
 */
export function vouched<T extends z.infer<typeof Vetting>>(vetting: T, runs: RecordedRuns): T {
  if (vetting.lifted === undefined) return vetting;
  return { ...vetting, lifted: vetting.lifted.filter((lift) => covers(lift, runs)) };
}

/**
 * Tells whether a lift's run covers the check it lifts: the run is a check of Edgar's own that passed, and every check only a person can run under that id has its path in that command or names the command as a whole token in its text; a check that needs an environment names it only in its summary, since its why and evidence name the command that failed for want of that environment, and none needs a person's access, which no run in the session has.
 * @param lift The lift.
 * @param runs The runs recorded on the tree judged.
 * @returns Whether the lift is kept.
 */
function covers(
  lift: NonNullable<z.infer<typeof Vetting>['lifted']>[number],
  runs: RecordedRuns,
): boolean {
  const command = runs.commands.get(lift.run);
  const checks = runs.checks.filter((check) => check.id === lift.finding);
  if (command === undefined || checks.length === 0) return false;
  return checks.every((check) => {
    if (check.personNeeds === 'access') return false;
    const texts =
      check.personNeeds === 'environment'
        ? [check.summary]
        : [check.summary, check.why, check.evidence];
    return command.includes(check.path) || texts.some((text) => names(text, command));
  });
}

/** What may come before a command a text names whole: the start, whitespace, a quote, a backtick or an opening parenthesis. */
const commandStart = '(?<=^|[\\s`\'"(])';

/** What may come after a command a text names whole: the end, whitespace, a quote or backtick, or sentence punctuation followed by whitespace or the end, so `test` never matches `test:e2e` or `test.integration`. */
const commandEnd = '(?=$|[\\s`\'"]|[.,;!?)](?:\\s|$))';

/**
 * Tells whether a text names a command whole, as `commandStart` and `commandEnd` bound it, so a short command never matches inside an ordinary word or a longer command.
 * @param text The text, if any.
 * @param command The command.
 * @returns Whether the text names it.
 */
function names(text: string | undefined, command: string): boolean {
  if (text === undefined || command.trim() === '') return false;
  const pattern = command.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${commandStart}${pattern}${commandEnd}`).test(text);
}

/**
 * Names the checks only a person can run that a verdict's kept lifts cover, as a verdict lists them.
 * @param vetting The verdict, its lifts already vouched for.
 * @param state The review rounds and the checks carried across a plan sent back.
 * @returns The lines of the checks lifted.
 */
function liftedLines(
  vetting: z.infer<typeof Vetting>,
  state: Pick<z.infer<typeof Reviewed>, 'rounds' | 'personChecks'>,
): Set<string> {
  const ids = new Set((vetting.lifted ?? []).map((lift) => lift.finding));
  return new Set(
    personFindings(state)
      .filter((finding) => ids.has(finding.id))
      .map(personLine),
  );
}

/**
 * Reads the verifier's reply: ship and hold go on to the evidence and the branch with what no check proved, and a held change's pull request, ready for review, names why under Open before merge; a change to a protected path, or a project whose approvals ask a person before the branch or the pull request, owes one plain question, since the project chose to be asked, and parks on a person before any branch: a hold states the verifier's risk, and every one recommends opening the pull request, as Edgar does without the gate; the verifier's own question is never put to a person, and its open items are named on the pull request. A replay ends before any branch, as `cleared` decides.
 * shortcut: `push_branch` and `open_pr` share this one wait before the branch, so nothing reaches the forge unapproved; split them once a project needs the branch pushed before a person approves the pull request.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The verifier's reply.
 * @returns The state for the hold wait, a jump to the evidence, the jump to the end for a replay, the jump back to the verifier for a reply that does not match, or the failure.
 */
export async function vetted(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Vetted>
    | Jump<'evidence' | 'vet' | 'ended', z.infer<typeof Vetted> | z.infer<typeof Reviewed>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'vet', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('vet', reply, VetReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: answer, state } = read.value;
  const vetting = vouched(answer, recordedRuns(state, true));
  return cleared(ports, context, { ...state, vetting: stoppedHeld(vetting, state) });
}

/**
 * Holds a card run's verdict for what its review left open when the loop stopped short of clean with no blocker left, or when its fixer left a blocker or a major, as heldOpen says, so the pull request names each finding as open before merge, a left blocker first: the verdict keeps what is left open, so the hold is never read as one only for proof; a run whose loop came out clean keeps its verdict.
 * @param vetting The verifier's verdict, or the one with the vet stage off.
 * @param state The reviewed state.
 * @returns The verdict.
 */
export function stoppedHeld(
  vetting: z.infer<typeof Vetting>,
  state: z.infer<typeof Reviewed>,
): z.infer<typeof Vetting> {
  if (state.stopped === undefined && leftOf(state.rounds).length === 0) return vetting;
  return heldOpen(vetting, state, state.stopped);
}

/**
 * Decides what a vetted change needs before the branch, the one gate every way to the branch passes, with the verifier on or off: a change whose review upheld checks only a person can run is held, as personHeld says, and so is one another part of whose change was declined, as partHeld says; a replay ends here with the change, its findings and the verdict in its state, and nothing reaches the forge; otherwise it goes on to the evidence when it touches no protected path and the project asks no approval, also when the verifier held it, since its pull request then says what the person who merges it must check; otherwise it owes one plain question with the answer Edgar recommends and parks on a person.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param next The vetted state.
 * @returns The jump to the end for a replay, the jump to the evidence, the state for the hold wait, or the failure.
 */
export async function cleared(
  ports: CardPorts,
  context: LocalContext,
  next: z.infer<typeof Vetted>,
): Promise<
  Result<z.infer<typeof Vetted> | Jump<'evidence' | 'ended', z.infer<typeof Vetted>>, CallFailure>
> {
  const vetting = partHeld(personHeld(next.vetting, next), next);
  const held = { ...next, vetting };
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return ok(new Jump('ended', held));
  if (next.project.approvals.length === 0) return ok(new Jump('evidence', held));
  const shown = (asking: Asking): Asking => withEvidence(asking, next.evidence);
  const asking =
    vetting.verdict === 'hold'
      ? holdQuestion(vetting.riskReason)
      : approvalQuestion(ranOf(next).text);
  const advice = advised(shown(asking), 'ship');
  const options = optionsOf(HoldOption.options);
  return ok(
    await ask(ports, context, held, {
      waitStep: 'hold',
      options,
      ...advice,
      consented: 'stage-approval',
    }),
  );
}

/**
 * Follows a person's answer to a change that waited before the branch: ship goes on to the evidence and the branch, stop tells the card and ends the run. No answer, which the deploy that adopted a run held before this release leaves, goes on the same way, as a hold now does with no question, unless the change touches a protected path or the project asks an approval: then the run waits again on the question it already asked.
 * shortcut: the null answer is kept for runs waiting at the upgrade, remove once no unfinished run has one.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer, or null.
 * @returns The state for the branch, the jump back to the wait or to the end, or the failure.
 */
export async function released(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof HoldAnswer> | null,
): Promise<
  Result<
    z.infer<typeof Vetted> | Jump<'hold' | 'ended', z.infer<typeof Vetted> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'hold', Vetted);
  if (!state.ok) return state;
  const guarded = state.value.project.approvals.length > 0;
  if (answer === null && guarded) return ok(new Jump('hold', state.value));
  if (answer?.answer !== 'stop') {
    await moved(ports, context, state.value, 'working', 'edgar');
    return ok(heard(state.value, answer?.text));
  }
  const found = problem(errors, 'error_flow_stopped', {
    question: 'the question about the unproven change',
  });
  const outside = outsideText(outsideFindings(state.value));
  return ok(
    await halted(ports, context, state.value, [stoppedText, ...outside].join('\n\n'), found),
  );
}

/**
 * The verdict when the vet stage is off: ship, with the plan's risk and nothing listed as untested, as no verifier looked.
 * @param state The reviewed state.
 * @returns The verdict.
 */
export function unvetted(state: z.infer<typeof Reviewed>): z.infer<typeof VetReply> {
  const { risk, riskReason } = state.plan;
  return { untested: [], risk, riskReason, verdict: 'ship' };
}

/** How much a change held for what its review left open risks at the least. */
const leftRisks: Record<z.infer<typeof Vetting>['risk'], z.infer<typeof Vetting>['risk']> = {
  low: 'medium',
  medium: 'medium',
  high: 'high',
};

/**
 * Holds a verdict on a change pushed with findings the review still upholds and would send to the fixer, or the blockers and majors a fixer left, never a minor one left for later, or with a review loop that stopped short of clean: each such finding, with its path, or the stop, is left open, listed as untested and kept apart, so the pull request names them as open before merge whatever a second look says, at a risk of at least medium; a review that left nothing open says so with an empty list, so a hold it once left can lift; checks only a person can run hold it too, as personHeld says.
 * @param vetting The verifier's verdict, or the one with the vet stage off.
 * @param state The reviewed state, whose last round holds the findings.
 * @param stopped Why the review loop stopped short of clean, if it did.
 * @returns The verdict, held when anything is left open.
 */
export function heldOpen(
  vetting: z.infer<typeof Vetting>,
  state: z.infer<typeof Reviewed>,
  stopped: string | undefined,
): z.infer<typeof Vetting> {
  const upheld = openOf(state.rounds);
  const placed = upheld.map((finding) => ({
    what: cutAtWord(`${finding.summary.replace(/[.!?]+$/, '')} (${finding.path})`, 300),
    why: 'My review still upholds this finding.',
    path: finding.path,
  }));
  const found = placed.map(({ path: _path, ...entry }) => entry);
  const stop =
    stopped === undefined || found.length > 0
      ? []
      : [{ what: cutAtWord(stopped, 300), why: 'My review stopped short of clean.' }];
  const leftOpen = [...placed, ...stop];
  if (leftOpen.length === 0) return personHeld({ ...vetting, leftOpen }, state);
  return personHeld(leftHeld(vetting, leftOpen, found, stopped ?? upheldReason), state);
}

/** Why a change is held for findings its review still upholds. */
const upheldReason = 'My review still upholds findings in this change.';

/** What a reviewer checks when Edgar holds a change for what its review left open. */
const leftQuestion = 'A person checks what the review left open before the merge.';

/**
 * Holds a verdict for what a review left open: each entry is kept apart and listed as untested, before what the verdict lists, at a risk of at least medium, with the reason given, and the verdict's own question and recommendation when it has them.
 * @param vetting The verdict.
 * @param leftOpen What the review left open.
 * @param listed The entries to list as untested.
 * @param riskReason Why the change is held.
 * @returns The held verdict.
 */
function leftHeld(
  vetting: z.infer<typeof Vetting>,
  leftOpen: NonNullable<z.infer<typeof Vetting>['leftOpen']>,
  listed: z.infer<typeof Vetting>['untested'],
  riskReason: string,
): z.infer<typeof Vetting> {
  return {
    ...vetting,
    untested: [...listed, ...vetting.untested].slice(0, 50),
    risk: leftRisks[vetting.risk],
    riskReason,
    verdict: 'hold',
    question: vetting.question ?? leftQuestion,
    recommendation: vetting.recommendation ?? 'stop',
    leftOpen,
  };
}

/**
 * Reads an untested item for matching only: lower case, with every run of punctuation and space as one space, so an item reworded only in those is the same item.
 * @param text The item.
 * @returns The text to match on.
 */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Keeps on the verdict of a second look every hold only Edgar sets, so a second look rewrites the verdict's words and drops what CI or evidence disproved but never lifts them: what review left open stays open, listed as untested once, and the checks only a person can run stay, recommending stop when one is rated a blocker or not rated, as stillChecked says; a verdict stored before person checks were kept finds them in the rounds, as personHeld does. A second look that holds keeps its own reason, question and recommendation; one that ships is held with Edgar's reason and keeps the recommendation the earlier verdict gave. A hold for another part is kept by partHeld.
 * @param vetting The second look's verdict.
 * @param earlier The verdict it judged again.
 * @param state The review rounds, a revision's handed over included, and the checks carried across a plan sent back, which rate the checks.
 * @returns The verdict, held for everything only Edgar sets.
 */
export function stillHeld(
  vetting: z.infer<typeof Vetting>,
  earlier: z.infer<typeof Vetting>,
  state: Pick<z.infer<typeof Reviewed>, 'rounds' | 'personChecks'>,
): z.infer<typeof Vetting> {
  const { leftOpen, personChecks } = earlier;
  const marked = leftOpen === undefined ? {} : { leftOpen };
  const recommendation = vetting.verdict === 'ship' ? earlier.recommendation : undefined;
  const kept = recommendation === undefined ? vetting : { ...vetting, recommendation };
  const open = leftOpen ?? [];
  const listed = new Set(vetting.untested.map((entry) => plain(entry.what)));
  const missing = open.flatMap(({ path: _path, ...entry }) =>
    listed.has(plain(entry.what)) ? [] : [entry],
  );
  const reason = vetting.verdict === 'hold' ? vetting.riskReason : upheldReason;
  const left = open.length === 0 ? { ...kept, ...marked } : leftHeld(kept, open, missing, reason);
  const held =
    personChecks === undefined ? personHeld(left, state) : stillChecked(left, personChecks, state);
  return held.verdict === 'hold' ? held : { ...vetting, ...marked };
}

/**
 * Holds a verdict for the checks only a person can run that an earlier verdict listed, but those its kept lifts cover, recommending stop when one is rated a blocker, not rated, or not found in the rounds.
 * @param vetting The verdict.
 * @param personChecks The checks, as the earlier verdict lists them.
 * @param state The review rounds and the checks carried across a plan sent back, which rate them.
 * @returns The verdict, held when any check is listed.
 */
function stillChecked(
  vetting: z.infer<typeof Vetting>,
  personChecks: readonly string[],
  state: Pick<z.infer<typeof Reviewed>, 'rounds' | 'personChecks'>,
): z.infer<typeof Vetting> {
  const lifted = liftedLines(vetting, state);
  const left = personChecks.filter((check) => !lifted.has(check));
  if (left.length === 0) return vetting;
  const rated = new Map(personFindings(state).map((finding) => [personLine(finding), finding]));
  return checksHeld(
    vetting,
    left,
    left.some((check) => blocks(rated.get(check))),
  );
}

/** A verdict with no word of the verifier's in it, which Edgar's own holds build on. */
const blank: z.infer<typeof Vetting> = {
  untested: [],
  risk: 'low',
  riskReason: '',
  verdict: 'ship',
};

/**
 * Tells whether only Edgar's own holds hold a verdict, so a second look has nothing of the verifier's to judge again: it lists what review left open, checks only a person can run or other parts declined, nobody left a push unjudged, everything it lists as untested is what review left open, so no claim of the verifier's, as one a hand-over joined in, goes unjudged, and its reason and question are exactly what Edgar writes for those holds on a verdict the verifier shipped; a reason or question of the verifier's own, as a hold it gave itself, keeps the second look.
 * @param vetting The verdict.
 * @returns Whether only Edgar's holds hold it.
 */
export function onlyEdgarHolds(vetting: z.infer<typeof Vetting>): boolean {
  const { leftOpen = [], personChecks = [], partEndings = [] } = vetting;
  const holds = leftOpen.length + personChecks.length + partEndings.length;
  if (vetting.unjudged === true || holds === 0) return false;
  const open = new Set(leftOpen.map((entry) => plain(entry.what)));
  if (vetting.untested.some((entry) => !open.has(plain(entry.what)))) return false;
  const left = leftOpen.length === 0 ? blank : leftHeld(blank, leftOpen, [], upheldReason);
  const checked = personChecks.length === 0 ? left : checksHeld(left, personChecks, true);
  const own =
    partEndings.length === 0
      ? checked
      : endingsHeld(checked, partEndings, checked.verdict === 'hold');
  const stored = vetting.question === undefined ? undefined : spoken(vetting.question);
  return own.riskReason === vetting.riskReason && own.question === stored;
}

/** Edgar's own hold wordings from before they were statements, each with the words that replaced it. */
const askedBefore: readonly (readonly [RegExp, string])[] = [
  [/Should a person check what my review left open before the merge\?/g, leftQuestion],
  [
    /Can a person run (this check|these \d+ checks) before the merge(, which my session cannot run)?: /g,
    'A person runs $1 before the merge: ',
  ],
  [/: is this pull request still needed\?$/, ', so this pull request may no longer be needed.'],
  [/\? (?=A person runs|Another part ended)/g, '. '],
  [/(A person runs [^]*)\?$/, '$1.'],
];

/**
 * Reads a verdict's stored question in today's words, so a hold Edgar wrote as a question before its texts became statements still reads as Edgar's own.
 * shortcut: kept for verdicts stored before this release, remove once no unfinished run holds one.
 * @param question The stored question.
 * @returns The same text in today's words.
 */
function spoken(question: string): string {
  return askedBefore.reduce((text, [was, now]) => text.replace(was, now), question);
}

/** Why a change is held when nothing else holds it but checks only a person can run. */
export const personReason =
  "Some checks need a person's access or an environment that could not be set up, so a person runs them before the merge.";

/**
 * Names a check only a person can run as a verdict lists it: what it asks, with the path it is about.
 * @param finding The check.
 * @returns Its line.
 */
function personLine(finding: z.infer<typeof Finding>): string {
  const summary = finding.summary.replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
  return cutAtWord(`${summary} (${finding.path})`, 600);
}

/**
 * Says, as a statement, that a person runs the checks only a person can run, naming each, after what a hold from elsewhere already says a reviewer checks, within the length a verdict's question keeps.
 * @param checks The checks.
 * @param asked What a hold from elsewhere says a reviewer checks, if any.
 * @returns The statement.
 */
function personQuestion(checks: readonly string[], asked: string | undefined): string {
  const own = asked === undefined ? '' : `${cutAtWord(asked.trim(), 140).replace(/[.!?]*$/, '.')} `;
  const opening = `${own}A person runs ${checks.length === 1 ? 'this check' : `these ${checks.length} checks`} before the merge: `;
  return `${opening}${cutAtWord(checks.join('; '), 299 - opening.length)}.`;
}

/**
 * Holds a verdict on a change whose review upheld checks only a person can run, also before a plan went back, but those its kept lifts cover, for proof only, so the pull request is still marked ready: its body lists each of them, its question asks the hold's own question first and then names them, a hold from elsewhere keeps its reason, the risk is at least medium, and a check rated a blocker, or not rated, recommends stop; a change with none keeps its verdict, and so does a verdict that already lists them, so applying it twice gives the same verdict.
 * @param vetting The verdict.
 * @param state The review rounds and the checks carried across a plan sent back.
 * @returns The verdict, held when any person check is upheld.
 */
function personHeld(
  vetting: z.infer<typeof Vetting>,
  state: Pick<z.infer<typeof Reviewed>, 'rounds' | 'personChecks'>,
): z.infer<typeof Vetting> {
  const ids = new Set((vetting.lifted ?? []).map((lift) => lift.finding));
  const found = personFindings(state).filter((finding) => !ids.has(finding.id));
  if (found.length === 0 || vetting.personChecks !== undefined) return vetting;
  return checksHeld(vetting, found.map(personLine), found.some(blocks));
}

/**
 * Tells whether a check only a person can run recommends stop: one rated a blocker, or not rated, or not known.
 * @param finding The check, or undefined when it is not known.
 * @returns Whether it blocks.
 */
function blocks(finding: z.infer<typeof Finding> | undefined): boolean {
  return finding === undefined || blocking(finding);
}

/**
 * Holds a verdict for the checks only a person can run, as personHeld says, given the lines that name them and whether one blocks.
 * @param vetting The verdict.
 * @param personChecks The checks, as a verdict lists them.
 * @param blocker Whether one is rated a blocker or not rated.
 * @returns The held verdict.
 */
function checksHeld(
  vetting: z.infer<typeof Vetting>,
  personChecks: readonly string[],
  blocker: boolean,
): z.infer<typeof Vetting> {
  const held = vetting.verdict === 'hold';
  return {
    ...vetting,
    risk: leftRisks[vetting.risk],
    riskReason: held ? vetting.riskReason : personReason,
    verdict: 'hold',
    question: personQuestion(personChecks, held ? vetting.question : undefined),
    recommendation: blocker ? 'stop' : (vetting.recommendation ?? 'ship'),
    personChecks: [...personChecks],
  };
}

/** Why a change is held when nothing else holds it but another part of its change. */
const partReason =
  'Another part of this change across repositories was declined, which often means the premise this change shares with it is wrong, already fixed, or no longer needed.';

/**
 * Says, as a statement, that the pull request may no longer be needed, naming each part that ended without one, after what a hold from elsewhere already says a reviewer checks, within the length a verdict's question keeps.
 * @param endings Each part's repository, ending and reason.
 * @param asked What a hold from elsewhere says a reviewer checks, if any.
 * @returns The statement.
 */
function partQuestion(endings: readonly string[], asked: string | undefined): string {
  const own = asked === undefined ? '' : `${cutAtWord(asked.trim(), 120).replace(/[.!?]*$/, '.')} `;
  const closing = ', so this pull request may no longer be needed.';
  const room = 300 - own.length - closing.length - 'Another part ended ()'.length;
  return `${own}Another part ended (${cutAtWord(endings.join('; '), room)})${closing}`;
}

/**
 * Holds a verdict on a change another part of whose change across repositories was declined: Edgar, never the verifier, lists each such part with its reason, keeps the pull request a draft until a person marks it ready, at a risk of at least medium, and recommends stop; its question names the parts after the question a hold from elsewhere asks; a change with no such part keeps its verdict, and a verdict that already lists the same parts stays as it is, so applying it twice gives the same verdict.
 * @param vetting The verdict.
 * @param state How the other parts of the change stand, as the verifier last read them.
 * @returns The verdict, held when any part was declined.
 */
export function partHeld(
  vetting: z.infer<typeof Vetting>,
  state: Pick<z.infer<typeof Reviewed>, 'partOutcomes'>,
): z.infer<typeof Vetting> {
  const partEndings = (state.partOutcomes ?? []).flatMap((part) =>
    part.ending === null || part.ending.ending !== 'declined'
      ? []
      : [cutAtWord(`${part.repository}: ${part.ending.ending}: ${part.ending.reason}`, 600)],
  );
  if (partEndings.length === 0) return vetting;
  if (vetting.partEndings?.join('\n') === partEndings.join('\n')) return vetting;
  return endingsHeld(
    vetting,
    partEndings,
    vetting.verdict === 'hold' && vetting.partEndings === undefined,
  );
}

/**
 * Holds a verdict for the other parts that were declined, as partHeld says, given the lines that name them and whether a hold from elsewhere already gives the reason and the first question.
 * @param vetting The verdict.
 * @param partEndings Each declined part with its repository and reason.
 * @param held Whether a hold from elsewhere keeps its reason and question.
 * @returns The held verdict.
 */
function endingsHeld(
  vetting: z.infer<typeof Vetting>,
  partEndings: readonly string[],
  held: boolean,
): z.infer<typeof Vetting> {
  return {
    ...vetting,
    risk: leftRisks[vetting.risk],
    riskReason: held ? vetting.riskReason : partReason,
    verdict: 'hold',
    question: partQuestion(partEndings, held ? vetting.question : undefined),
    recommendation: 'stop',
    partEndings: [...partEndings],
  };
}
