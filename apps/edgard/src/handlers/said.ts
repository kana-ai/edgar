import { Held, Plan, TriageAnswer, type HoldReason } from '@edgar/extension-workflows';
import type { OutputOf, TimelineStep } from '@edgar/contracts';
import { fromThrowing } from '@edgar/core';
import type { stepRow } from '@edgar/database';
import { z } from 'zod';

type Step = z.output<typeof stepRow>;

/** What a step produced, as the detail panel shows it. */
export type Summary = NonNullable<OutputOf<'runsStep'>['summary']>;

type Item = NonNullable<Summary['items']>[number];

/** The tag a timeline row shows after its bar. */
export type Note = NonNullable<z.output<typeof TimelineStep>['tag']>;

/** What every agent step stores: the model's last reply. */
const Reply = z.object({ text: z.string() });

const Failure = z.object({ code: z.string(), message: z.string() });

const PlanDecline = z.strictObject({ decline: z.string() });

const PlanWait = z.strictObject({ wait: z.string(), until: z.string() });

const ImplementAnswer = z.union([
  z.strictObject({ test: z.strictObject({ name: z.string(), run: z.string() }).nullable() }),
  z.strictObject({ replan: z.string() }),
]);

const ReviewAnswer = z.strictObject({
  findings: z.array(z.strictObject({ id: z.string(), path: z.string(), summary: z.string() })),
});

const BounceAnswer = z.strictObject({
  upheld: z.array(z.string()),
  dropped: z.array(z.strictObject({ id: z.string(), reason: z.string() })),
  own: z
    .array(z.strictObject({ id: z.string(), path: z.string(), summary: z.string() }))
    .default([]),
  risk: z.enum(['low', 'medium', 'high']).optional(),
  riskReason: z.string().optional(),
});

const VetAnswer = z.strictObject({
  untested: z.array(z.strictObject({ what: z.string(), why: z.string() })),
  risk: z.enum(['low', 'medium', 'high']),
  riskReason: z.string(),
  verdict: z.enum(['ship', 'hold']),
  changed: z.string().optional(),
  question: z.string().optional(),
  recommendation: z.enum(['ship', 'stop']).optional(),
});

/** The base proof's state: the proof, or the refusal it handed on. */
const Proof = z.union([
  z.object({ proof: z.enum(['fails_on_base', 'not_a_bug']) }),
  z.object({ refusal: Failure }),
]);

/** Each check's name and verdict, as verify stores them. */
const Ran = z.array(z.object({ name: z.string(), verdict: z.string() }));

/** The checks' state: the refusal with each check's verdict once they were kept, read first so a refusal that also carries verdicts keeps it, their outcome with the checks the project lists, failed for a pull request a review read with the checks it failed before any fix, or, after `checked` sent it back, the refusals so far. */
const Checks = z.union([
  z.object({ refusal: Failure, verify: z.object({ checks: Ran }).optional() }),
  z.object({
    verify: z.object({
      verdict: z.enum(['passed', 'no_checks', 'unproved', 'failed']),
      checks: Ran,
    }),
    project: z.object({ checks: z.array(z.unknown()) }).optional(),
  }),
  z.object({ failures: z.array(Failure).min(1) }),
]);

const Pull = z.object({ pull: z.object({ url: z.string() }) });

/** The CI stage's state: the ready or stop decision, once made. */
const Ci = z.object({
  ci: z.object({
    ready: z.object({ basis: z.string() }).nullable(),
    stopped: z.object({}).nullable(),
    failing: z.object({}).nullable().default(null),
  }),
});

/**
 * Builds a summary within the wire's limits.
 * @param lines The sentences, cut to eight of 300 characters.
 * @param items The list, cut to 50 of 1000 characters.
 * @returns The summary, with no items key when the list is empty.
 */
function said(lines: readonly string[], items: readonly Item[] = []): Summary {
  const clipped = lines.slice(0, 8).map((line) => line.slice(0, 300));
  if (items.length === 0) return { lines: clipped };
  const listed = items.slice(0, 50).map((item) => ({ ...item, text: item.text.slice(0, 1000) }));
  return { lines: clipped, items: listed };
}

/** What each triage decision says on the run page. */
const decided = {
  work: 'Decided to work on it.',
  nothing: 'Decided to change nothing.',
  person: 'Decided a person must act, not code.',
  review: 'Decided the card asks only for a review of a pull request.',
  move: 'Decided the finding belongs to another project.',
  wait: 'Decided to wait for an earlier run of the project to plan.',
} as const satisfies Record<z.output<typeof TriageAnswer>['decision'], string>;

/**
 * Reads triage's answer.
 * shortcut: a run triaged before "nothing" existed stored "decline", and one triaged before triage stopped asking may have stored "ask"; neither parses now, so its triage panel shows no summary; add a reading of them only if those runs are still opened.
 * @param answer The decoded reply.
 * @returns The decision and its reason, or undefined for another shape.
 */
function triageSaid(answer: unknown): Summary | undefined {
  const parsed = TriageAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  const { decision, reason } = parsed.data;
  return said([decided[decision], reason]);
}

/**
 * Reads the planner's answer.
 * @param answer The decoded reply.
 * @returns The title, type and risk, with the paths and tests as items; the reason of a decline; the time and reason of a wait; or undefined for another shape.
 */
function planSaid(answer: unknown): Summary | undefined {
  const declined = PlanDecline.safeParse(answer);
  if (declined.success) return said(['Declined to plan it.', declined.data.decline]);
  const waiting = PlanWait.safeParse(answer);
  if (waiting.success) return said([`Waits until ${waiting.data.until}: ${waiting.data.wait}`]);
  const plan = Plan.safeParse(answer);
  if (!plan.success) return undefined;
  const { title, type, risk, riskReason, paths, tests } = plan.data;
  return said(
    [title, `Type: ${type}`, `Risk: ${risk}. ${riskReason}`],
    [
      ...paths.map((path) => ({ text: `Changes ${path}` })),
      ...tests.map((test) => ({ text: `Test: ${test}` })),
    ],
  );
}

/**
 * Reads the implementer's answer.
 * @param answer The decoded reply.
 * @returns The test and its command, no test, the reason it sent the plan back, or undefined for another shape.
 */
function implementSaid(answer: unknown): Summary | undefined {
  const parsed = ImplementAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  if ('replan' in parsed.data) return said(['Sent the plan back.', parsed.data.replan]);
  const { test } = parsed.data;
  if (test === null) return said(['Named no test.']);
  return said([`Added the test ${test.name}.`, `Run it with: ${test.run}`]);
}

/**
 * Reads the reviewer's answer.
 * @param answer The decoded reply.
 * @returns How many findings, each as an item, or undefined for another shape.
 */
function reviewSaid(answer: unknown): Summary | undefined {
  const parsed = ReviewAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  const { findings } = parsed.data;
  if (findings.length === 0) return said(['Found nothing to fix.']);
  return said(
    [`Found ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}.`],
    findings.map((finding) => ({ text: `${finding.id} in ${finding.path}: ${finding.summary}` })),
  );
}

/**
 * Reads the bouncer's answer.
 * @param answer The decoded reply.
 * @returns The upheld findings and the ones it found itself in the bad tone, the dropped ones muted with their reasons, and its risk, or undefined for another shape.
 */
function bounceSaid(answer: unknown): Summary | undefined {
  const parsed = BounceAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  const { upheld, dropped, own, risk, riskReason } = parsed.data;
  const found = own.length === 0 ? '' : `, found ${own.length} itself`;
  return said(
    [
      `Upheld ${upheld.length}, dropped ${dropped.length}${found}.`,
      ...(risk === undefined ? [] : [`Risk: ${risk}. ${riskReason ?? ''}`.trim()]),
    ],
    [
      ...upheld.map((id): Item => ({ text: `${id} upheld`, tone: 'bad' })),
      ...dropped.map((entry): Item => ({
        text: `${entry.id} dropped: ${entry.reason}`,
        tone: 'muted',
      })),
      ...own.map((entry): Item => ({
        text: `${entry.id} found in ${entry.path}: ${entry.summary}`,
        tone: 'bad',
      })),
    ],
  );
}

/**
 * Reads the verifier's answer.
 * @param answer The decoded reply.
 * @returns The verdict, the risk, the question a hold asks a person with the answer it recommends, and what no check proved, or undefined for another shape.
 */
function vetSaid(answer: unknown): Summary | undefined {
  const parsed = VetAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  const { verdict, risk, riskReason, untested, question, recommendation } = parsed.data;
  const lines = [
    verdict === 'ship' ? 'Cleared it for a pull request.' : 'Held it for a person to release.',
    `Risk: ${risk}. ${riskReason}`,
    ...(question === undefined ? [] : [`Asks a person: ${question}`]),
    ...(recommendation === undefined ? [] : [`Recommends: ${recommendation}.`]),
  ];
  if (untested.length > 0) lines.push('Not proved by any check:');
  return said(
    lines,
    untested.map((entry) => ({ text: `${entry.what}: ${entry.why}` })),
  );
}

/**
 * Reads the state verify and checked store.
 * @param output The stored output.
 * @returns Each check with its verdict, that the project lists none, or the refusal; undefined for another shape.
 */
function checksSaid(output: unknown): Summary | undefined {
  const parsed = Checks.safeParse(output);
  if (!parsed.success) return undefined;
  const state = parsed.data;
  if ('refusal' in state) return said([state.refusal.message], itemsOf(state.verify?.checks ?? []));
  if ('failures' in state)
    return said(['The checks refused the change.', state.failures.at(-1)?.message ?? '']);
  const { verdict, checks } = state.verify;
  if (verdict === 'no_checks')
    return said([
      nothingDue(state.project)
        ? "None of the project's checks covers the paths this change touches."
        : 'This project lists no checks.',
    ]);
  const ran = `Ran ${checks.length} ${checks.length === 1 ? 'check' : 'checks'}.`;
  return said(
    verdict === 'unproved'
      ? [ran, 'None proves the change: each fails on the base commit too or is advisory.']
      : [ran],
    itemsOf(checks),
  );
}

/**
 * Tells whether the project lists checks, so a verdict of none means none was due for the paths changed, as the card and the pull request's body say, not that the project sets none.
 * @param project The project the checks state carries, absent in a state stored before it did.
 * @returns True when the project lists any check.
 */
function nothingDue(project: { readonly checks: readonly unknown[] } | undefined): boolean {
  return project !== undefined && project.checks.length > 0;
}

/**
 * Lists each check with its verdict.
 * @param checks The checks.
 * @returns One item each, good when it passed.
 */
function itemsOf(checks: z.output<typeof Ran>): readonly Item[] {
  return checks.map((check) => ({
    text: `${check.name}: ${check.verdict}`,
    tone: check.verdict === 'passed' ? 'good' : 'bad',
  }));
}

/**
 * Reads a state that carries the pull request.
 * @param output The stored output.
 * @returns Its link, or undefined for another shape.
 */
function pullSaid(output: unknown): Summary | undefined {
  const parsed = Pull.safeParse(output);
  return parsed.success ? said([`Pull request: ${parsed.data.pull.url}`]) : undefined;
}

/** The agent steps whose reply reads as a summary, by step name. */
const agentReaders: ReadonlyMap<string, (answer: unknown) => Summary | undefined> = new Map([
  ['triage', triageSaid],
  ['plan', planSaid],
  ['implement', implementSaid],
  ['review', reviewSaid],
  ['bounce', bounceSaid],
  ['vet', vetSaid],
]);

/** The other steps whose stored state reads as a summary, by step name. */
const stateReaders: ReadonlyMap<string, (output: unknown) => Summary | undefined> = new Map([
  ['verify', checksSaid],
  ['checked', checksSaid],
  ['draft', pullSaid],
  ['opened', pullSaid],
]);

/** The state a timed wait on other work stores as its input, of which only what it waits for is read. */
const Waiting = z.object({ holding: Held });

/** Why each run or pull request holds a wait, in the run page's words. */
const holdWords = {
  named: 'triage named it',
  paths: 'its plan changes a path this plan changes',
  targets: 'it fixes a package this card fixes',
  change: 'it may make the same change',
  lines: 'it changes some of the same lines differently',
  covers: 'it already makes the same change, so the card follows it until it merges',
  opener: 'the run that opened the pull request is still working on it',
  revision: 'a revision of the pull request is still pushing to it',
  review: 'another review of the pull request is still pushing to it',
} as const satisfies Record<HoldReason, string>;

/**
 * Reads what a timed wait on other work waits for, from its stored input.
 * @param step The wait step.
 * @returns The runs and pull requests that hold it and when it checks again, or undefined for a wait that recorded none.
 */
export function waitHeld(step: Step): z.output<typeof Held> | undefined {
  if (step.kind !== 'wait') return undefined;
  const parsed = Waiting.safeParse(step.input);
  return parsed.success && parsed.data.holding.by.length > 0 ? parsed.data.holding : undefined;
}

/**
 * Counts what holds a wait in words.
 * @param count How many runs or pull requests hold it.
 * @returns "another run or pull request" for one, else the count.
 */
export function holdersText(count: number): string {
  return count === 1 ? 'another run or pull request' : `${count} other runs or pull requests`;
}

/**
 * Says what a timed wait on other work waits for: how many runs or pull requests hold it and how many are listed when the record cut some, each listed one with its link and why it holds the run, and, while it still waits, when it checks again.
 * @param held What the wait recorded.
 * @param waiting Whether the wait is still under way.
 * @returns The summary.
 */
function heldSaid(held: z.output<typeof Held>, waiting: boolean): Summary {
  const { until, by, total = by.length } = held;
  const shown = total > by.length ? `, ${by.length} shown` : '';
  const line = waiting
    ? `Held by ${holdersText(total)}${shown}. Checks again at ${until}.`
    : `Waited for ${holdersText(total)}${shown}.`;
  return said(
    [line],
    by.map((holder) => ({
      text: `${holder.title}${holder.link === undefined ? '' : ` (${holder.link})`}: ${holdWords[holder.why]}`,
    })),
  );
}

/**
 * Says what a step produced in plain sentences, read from its stored output, or, for a timed wait on other work, what it waits for, read from its stored input.
 * @param step The step.
 * @returns The summary, or undefined for a step with none or an output that does not read as one.
 */
export function summaryOf(step: Step): Summary | undefined {
  const held = waitHeld(step);
  if (held !== undefined) return heldSaid(held, step.status === 'waiting');
  const agent = agentReaders.get(step.name);
  if (agent === undefined) return stateReaders.get(step.name)?.(step.output);
  const reply = Reply.safeParse(step.output);
  if (!reply.success) return undefined;
  const json = fromThrowing(
    (): unknown => JSON.parse(reply.data.text),
    () => undefined,
  );
  return json.ok ? agent(json.value) : undefined;
}

/**
 * Tags a base proof that was skipped or refused.
 * @param step The base step.
 * @returns The tag, or undefined when the test failed on the base as it should.
 */
function baseNote(step: Step): Note | undefined {
  const parsed = Proof.safeParse(step.output);
  if (!parsed.success) return undefined;
  if ('refusal' in parsed.data) return { text: 'Test not proven', tone: 'bad' };
  return parsed.data.proof === 'not_a_bug'
    ? { text: 'Skipped: not a bug card', tone: 'muted' }
    : undefined;
}

/**
 * Tags checks that failed, that the project does not set, that none was due for the paths changed, or that never ran after the base proof refused.
 * @param step The verify step.
 * @returns The tag, or undefined when the checks passed.
 */
function verifyNote(step: Step): Note | undefined {
  const parsed = Checks.safeParse(step.output);
  if (!parsed.success || 'failures' in parsed.data) return undefined;
  if ('refusal' in parsed.data)
    return parsed.data.refusal.code === 'error_verify_failed' || parsed.data.verify !== undefined
      ? { text: 'Checks failed', tone: 'bad' }
      : { text: 'Skipped', tone: 'muted' };
  if (parsed.data.verify.verdict === 'failed') return { text: 'Checks failed', tone: 'bad' };
  if (parsed.data.verify.verdict === 'unproved') return { text: 'Nothing proved', tone: 'bad' };
  if (parsed.data.verify.verdict !== 'no_checks') return undefined;
  return nothingDue(parsed.data.project)
    ? { text: 'No check due', tone: 'muted' }
    : { text: 'No checks set', tone: 'bad' };
}

/**
 * Tags a CI cycle that only passed the state on, since an earlier cycle had decided or a real failure waits for the fixer.
 * @param step The CI cycle.
 * @returns The tag, or undefined for a cycle that looked at CI.
 */
function cycleNote(step: Step): Note | undefined {
  const parsed = Ci.safeParse(step.input);
  if (!parsed.success) return undefined;
  const { ready, stopped, failing } = parsed.data.ci;
  return ready !== null || stopped !== null || failing !== null
    ? { text: 'Skipped', tone: 'muted' }
    : undefined;
}

/**
 * Tags a ready step that left the pull request a draft, since CI stopped it, or that rested on Edgar's checks, since the repository has no CI or reported no check within three minutes of the push.
 * @param step The ready step.
 * @returns The tag, or undefined when it marked the pull request ready on the forge's CI.
 */
function readyNote(step: Step): Note | undefined {
  const parsed = Ci.safeParse(step.output);
  if (!parsed.success) return undefined;
  if (parsed.data.ci.stopped !== null) return { text: 'Left as a draft', tone: 'bad' };
  return parsed.data.ci.ready?.basis === 'edgar_verify'
    ? { text: 'No CI', tone: 'muted' }
    : undefined;
}

/**
 * Tags the gate of a stage that jumped past its stage, since the run's project turns it off.
 * @param step The `stage-<name>` gate.
 * @returns The tag, or undefined when the gate started its stage or asked a person first.
 */
function gateNote(step: Step): Note | undefined {
  const stage = step.name.slice('stage-'.length);
  return step.jump_to !== null && step.jump_to !== stage
    ? { text: 'Skipped: turned off', tone: 'muted' }
    : undefined;
}

/** The steps whose success can hide that they did nothing or refused, by step name. */
const noteReaders: ReadonlyMap<string, (step: Step) => Note | undefined> = new Map([
  ['base', baseNote],
  ['verify', verifyNote],
  ['ci-1', cycleNote],
  ['ci-2', cycleNote],
  ['ci-3', cycleNote],
  ['ready', readyNote],
  ['stage-triage', gateNote],
  ['stage-review', gateNote],
  ['stage-bounce', gateNote],
  ['stage-vet', gateNote],
]);

/**
 * Tags a succeeded step whose output shows it skipped, refused or left something undone, so its tick never claims more than happened.
 * @param step The step.
 * @returns The tag, or undefined for none.
 */
export function noteOf(step: Step): Note | undefined {
  return noteReaders.get(step.name)?.(step);
}
