import {
  err,
  fromThrowing,
  ok,
  operationId,
  problem,
  type CallFailure,
  type Problem,
  type Result,
  type Slot,
} from '@edgar/core';
import { Jump, type CardStage, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { declinedText, planRejectedText } from '../shared/messages';
import { freeze, verifyFrozen } from './plan';
import { partPlanned, planReply, startParts } from './parts';
import type { CardPorts } from '../shared/ports';
import {
  Analysis,
  Bounced,
  BouncerRisk,
  Finding,
  Findings,
  Implemented,
  type Halt,
  Planned,
  Proved,
  type Reask,
  reaskReplyLimit,
  Refused,
  Reviewable,
  Reviewed,
  Seen,
  Slotted,
  stop,
  Triaged,
  diffLimit,
  type ProjectFacts,
  type RunInput,
  type Stop,
  noWork,
} from '../shared/state';
import { seenWrite } from '../verdicts/triage';
import {
  againstBase,
  dueChecks,
  runChecks,
  type ProjectCheck,
  type VerifyOutcome,
} from '../verdicts/verify';
import { changedLines, smallChangeLines } from '../verdicts/review';

/** What every agent step ends with: the model's last reply, the model that answered, and whether it was the agent's fallback model; replies stored before the model was recorded have neither. */
export const Reply = z.object({
  text: z.string(),
  model: z.string().optional(),
  fallback: z.boolean().optional(),
});
/** What every agent step ends with. */
export type Reply = z.infer<typeof Reply>;

/**
 * Reads the state an earlier step was stored with; a state that no longer parses is a stop, never a guess.
 * @param ports The ports.
 * @param context The step's context.
 * @param step The earlier step, whose stored input is the state.
 * @param schema The state's schema.
 * @returns The state, or the failure.
 */
export async function carried<T>(
  ports: Pick<CardPorts, 'stored'>,
  context: StepContext,
  step: string,
  schema: z.ZodType<T>,
): Promise<Result<T, CallFailure>> {
  const raw = await ports.stored(context, step);
  if (!raw.ok) return raw;
  const parsed = schema.safeParse(raw.value);
  if (parsed.success) return ok(parsed.data);
  return err(stop(problem(errors, 'error_flow_state_invalid', { step })));
}

/** A reply that matched its step's schema: its value, and the state rid of the step's earlier problems. */
export interface Read<T, S> {
  readonly value: T;
  readonly state: Omit<S, 'reask'>;
}

/**
 * Names where in a reply a schema issue is.
 * @param issue The issue.
 * @returns The dotted path, or "the top level".
 */
function whereOf(issue: z.core.$ZodIssue | undefined): string {
  return issue === undefined || issue.path.length === 0
    ? 'the top level'
    : issue.path.map(String).join('.');
}

/**
 * Says what a schema issue wants, with the size the reply had when a text or a list was too long or too short.
 * @param issue The issue, parsed with its input.
 * @returns The reason, such as "at most 2000 characters; yours had 3412".
 */
function reasonOf(issue: z.core.$ZodIssue): string {
  if (issue.code !== 'too_big' && issue.code !== 'too_small') return issue.message;
  if (issue.origin !== 'string' && issue.origin !== 'array') return issue.message;
  const unit = issue.origin === 'string' ? 'characters' : 'items';
  const bound = issue.code === 'too_big' ? `at most ${issue.maximum}` : `at least ${issue.minimum}`;
  const input = issue.input;
  const had =
    typeof input === 'string' || Array.isArray(input) ? `; yours had ${input.length}` : '';
  return `${bound} ${unit}${had}`;
}

/** A reply wrapped whole in one code fence, with an optional json tag. */
const fencedReply = /^```(?:json)?[ \t]*\n([\s\S]*?)\n?```$/i;

/**
 * Parses an agent's reply as JSON, reading inside one code fence when the fence wraps the whole reply, as models often send it.
 * @param text The reply.
 * @returns The parsed value, or not JSON.
 */
export function replyJson(text: string): Result<unknown, string> {
  const trimmed = text.trim();
  const inner = fencedReply.exec(trimmed)?.[1] ?? trimmed;
  return fromThrowing(
    (): unknown => JSON.parse(inner),
    () => 'not JSON',
  );
}

/**
 * Parses an agent's reply as one JSON object of a shape. The first reply that does not match goes back to its agent step once, with each problem named in the state, which the step's prompt shows; a second stops the run with the first issue.
 * @param step The agent step the reply came from, which the jump goes back to.
 * @param reply The reply.
 * @param schema The shape.
 * @param state The state the agent step was stored with, which counts the attempt.
 * @returns The value with the state, the jump back to the agent step, or the stop.
 */
export function reread<N extends string, S extends { readonly reask?: Reask | undefined }, T>(
  step: N,
  reply: Reply,
  schema: z.ZodType<T>,
  state: S,
): Result<Read<T, S> | Jump<N, S>, Stop> {
  const { reask: last, ...rest } = state;
  const json = replyJson(reply.text);
  const parsed = schema.safeParse(json.ok ? json.value : undefined, { reportInput: true });
  if (parsed.success) return ok({ value: parsed.data, state: rest });
  const issues = parsed.error.issues;
  if (last?.step === step) {
    const where = whereOf(issues[0]);
    const reason = json.ok ? (issues[0]?.message ?? 'no value') : json.error;
    return err(stop(problem(errors, 'error_flow_answer_invalid', { step, where, reason })));
  }
  const problems = json.ok
    ? issues.slice(0, 20).map((issue) => `${whereOf(issue)}: ${reasonOf(issue)}`.slice(0, 300))
    : ['the top level: not JSON'];
  const reask = { step, problems, reply: reply.text.slice(0, reaskReplyLimit) };
  return ok(new Jump(step, { ...state, reask }));
}

/**
 * Reads the project as it is now; when its configuration changed since the plan froze it, the run goes on with the project as it was then, as a run stays on the release it started on, so a change to the workspace never ends a run in flight. A change that adds a protected path or an approval stops the run instead, since a run never goes on without a gate its project now asks for.
 * shortcut: the run keeps the frozen checks and settings and says nothing of the change; tell the card once a person needs to know a run used an older configuration.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A state the plan froze.
 * @returns The project as the plan froze it, or the stop for an added gate, or the failure to read it.
 */
export async function current(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
): Promise<Result<ProjectFacts, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  const checked = verifyFrozen(state.frozen, {
    input: state.input,
    configuration: project.value.configuration,
  });
  if (checked.ok) return ok(project.value);
  const frozen = state.project;
  const added =
    project.value.protected.some((path) => !frozen.protected.includes(path)) ||
    project.value.approvals.some((gate) => !frozen.approvals.includes(gate));
  return added ? err(stop(checked.error)) : ok(frozen);
}

/**
 * Refuses a run whose card's author is outside the team before any step that pushes or checks out.
 * @param state Any state.
 * @returns Nothing, or the read-only stop.
 */
export function teamOnly(state: {
  readonly input: { readonly trust: RunInput['trust'] };
}): Result<void, Stop> {
  return state.input.trust === 'team'
    ? ok(undefined)
    : err(stop(problem(errors, 'error_flow_read_only')));
}

/**
 * The first step: owes the "seen" reaction before any model runs, and reads the project and its other open cards Edgar has runs for; a run that is one part of a change another run planned goes straight to its checkout with the plan it was given, since that run saw the card, triaged and planned it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the owed write joins.
 * @param input The run input.
 * @returns The run input, the project and the other cards, or a part's jump to its checkout.
 */
export async function seen(
  ports: CardPorts,
  context: LocalContext,
  input: RunInput,
): Promise<Result<z.infer<typeof Seen> | Jump<'slot', z.infer<typeof Planned>>, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  if (input.part !== undefined)
    return ok(
      new Jump('slot', partPlanned({ input, project: project.value, others: [] }, input.part)),
    );
  for (const card of cardsOf(input)) {
    const operation =
      card.suffix === ''
        ? operationId(context.runId, 0)
        : operationId(`${context.runId}:seen${card.suffix}`, 0);
    await ports.owe(context, seenWrite(card.target, operation, ports.now()));
  }
  return ok({ input, project: project.value, others: [...(await ports.others(context))] });
}

/**
 * The cards a run answers for: its own, then each other finding its batch carries, with the suffix that keeps each card's writes apart; its own card has none, so a run stored before batches owes the same writes.
 * @param input The run input.
 * @returns Each card's id and suffix.
 */
function cardsOf(
  input: RunInput,
): readonly { readonly target: RunInput['item']['upstreamId']; readonly suffix: string }[] {
  return [
    { target: input.item.upstreamId, suffix: '' },
    ...input.riders.map((rider) => ({ target: rider.upstreamId, suffix: `:${rider.upstreamId}` })),
  ];
}

/**
 * Names the card comment a run owes for an event: one per run, as a question's is, so a later run on the same card writes comments of its own and never takes over an earlier run's.
 * @param event The event, such as `opened`.
 * @param run The run.
 * @returns The comment's slot.
 */
export function commentSlot(event: string, run: string): Slot {
  return `comment:${event}:${run}`;
}

/**
 * Owes one comment for an event on the card and on each other card its batch carries; the event names the slot and the write's operation, so a replay posts it once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param event The event, such as opened or declined.
 * @param text What the comment says.
 * @returns Nothing.
 */
export async function comment(
  ports: CardPorts,
  context: LocalContext,
  state: { readonly input: RunInput },
  event: string,
  text: string,
): Promise<void> {
  for (const card of cardsOf(state.input)) {
    await ports.owe(context, {
      operationId: operationId(`${context.runId}:comment:${event}${card.suffix}`, 0),
      target: card.target,
      slot: commentSlot(event, context.runId),
      desired: text,
      queuedAt: ports.now(),
    });
  }
}

/**
 * Owes the move of a team run's card, and of each other card its batch carries, to a stage, on its feed's own mount, where the feed's `statuses` name the state; a feed that names none moves nothing, and an outside author's card, whose run never changes code, is never moved.
 * shortcut: nothing moves a card to done yet; a deploy watch, not yet built, will call this with done.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param stage The stage the card moves to.
 * @returns Nothing.
 */
export async function moved(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  stage: CardStage,
): Promise<void> {
  if (state.input.trust !== 'team') return;
  for (const card of cardsOf(state.input)) {
    const write = {
      operationId: operationId(`${context.runId}:status:${stage}${card.suffix}`, 0),
      target: card.target,
      slot: 'status',
      desired: stage,
      queuedAt: ports.now(),
    } as const;
    await ports.owe(context, write, 'source');
  }
}

/**
 * Owes the comment that says why the run ends, under the `ended` slot the engine's own ending uses, so the card is told once; then hands the problem to the last step, which stops the run with it; a failing step would roll the comment back.
 * @param ports The ports.
 * @param context The step's context.
 * @param state Any state with the run input.
 * @param text What the comment says.
 * @param found The problem the run ends with.
 * @returns The jump to the last step.
 */
export async function halted(
  ports: CardPorts,
  context: LocalContext,
  state: { readonly input: RunInput },
  text: string,
  found: Problem,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  await comment(ports, context, state, 'ended', text);
  return new Jump('ended', { halt: found });
}

/**
 * Saves the plan and freezes the input and non-secret configuration; an outside author's card gets the plan as a read-only answer, a planner that declines tells the card why and ends the run, and a reply that does not match goes back to the planner once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the answer joins.
 * @param reply The planner's reply.
 * @returns The planned state, the jump that ends the run, or the stop.
 */
export async function planned(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Planned>
    | Jump<
        'plan' | 'ended',
        z.infer<typeof Planned> | z.infer<typeof Triaged> | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'plan', Triaged);
  if (!stored.ok) return stored;
  const read = reread('plan', reply, planReply(stored.value.project), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: plan, state } = read.value;
  if ('decline' in plan) {
    const reason = plan.decline;
    const found = problem(errors, 'error_flow_declined', { step: 'plan', reason });
    return ok(await halted(ports, context, state, declinedText('plan', reason), found));
  }
  const frozen = freeze(state.input, state.project.configuration);
  if (state.input.trust !== 'team') {
    const operation = operationId(context.runId, 1);
    const write = {
      operationId: operation,
      target: state.input.item.upstreamId,
      slot: commentSlot('answer', context.runId),
      desired: plan.summary,
      queuedAt: ports.now(),
    } as const;
    await ports.owe(context, write);
  }
  const planned = { ...state, plan, frozen };
  const started = await startParts(ports, context, planned);
  return started.ok ? ok(planned) : started;
}

/**
 * Reads the analyst's answer into the triaged state; one that does not parse goes back to the analyst once, and a second is a stop.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The analyst's reply.
 * @returns The triaged state with the analysis, the jump back to the analyst, or the stop.
 */
export async function analyzed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Triaged> | Jump<'analyze', z.infer<typeof Triaged>>, CallFailure>
> {
  const stored = await carried(ports, context, 'analyze', Triaged);
  if (!stored.ok) return stored;
  const read = reread('analyze', reply, Analysis, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  return ok({ ...read.value.state, analysis: read.value.value });
}

/**
 * Makes the run's checkout at the base: the run input's when given, else the default branch's head now; a replanned run keeps the checkout and questions it had.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state.
 * @param signal Stops the reads.
 * @returns The state with the slot, or the failure.
 */
export async function slotted(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Slotted>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  if (state.replan !== null) {
    const { slot, asked, instructions } = state.replan;
    return ok({ ...state, slot, failures: [], rounds: [], asked, instructions, work: noWork });
  }
  const { mount, repository, defaultBranch } = state.project;
  const forge = ports.forges.get(mount);
  if (forge === undefined) return err(stop(problem(errors, 'error_forge_unknown', { mount })));
  const head =
    state.input.base === null
      ? await forge.head(repository, defaultBranch, signal)
      : ok(state.input.base);
  if (!head.ok) return head;
  if (head.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const path = await ports.slot(context, repository, head.value, signal);
  if (!path.ok) return path;
  const slot = { path: path.value, base: head.value };
  return ok({
    ...state,
    slot,
    failures: [],
    rounds: [],
    asked: [],
    instructions: [],
    work: noWork,
  });
}

/** What the implementer answers: the test it added, what of the plan it left undone, a commit message and notes for the pull request, or why the plan is wrong. */
const ImplementAnswer = z.union([
  Implemented.pick({ test: true }).extend({
    notDone: z.array(z.string().min(1).max(300)).max(20).default([]),
    commitMessage: z.string().min(1).max(72).optional(),
    notes: z.string().min(1).max(2000).optional(),
    proofSkipped: z.string().min(1).max(300).optional(),
  }),
  z.strictObject({ replan: z.string().min(1).max(1000) }),
]);

/**
 * Reads the test the implementer says it added, keeping its commit message and notes; work it says it left undone is refused with how many parts it listed, so the checks' decision sends it back while the list shrinks and parks on a person when it does not or the attempts run out; a plan it found wrong goes back to planning once with the reason, and a second time ends the run with a comment; a reply that does not match goes back to the implementer once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param reply The implementer's reply.
 * @returns The state with the test, a jump back to the plan or to the end, or the stop.
 */
export async function implemented(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Implemented>
    | Jump<
        'plan' | 'implement' | 'checked' | 'ended',
        | z.infer<typeof Implemented>
        | z.infer<typeof Triaged>
        | z.infer<typeof Slotted>
        | z.infer<typeof Refused>
        | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'implement', Slotted);
  if (!stored.ok) return stored;
  const read = reread('implement', reply, ImplementAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: named, state } = read.value;
  if ('test' in named) {
    const work = {
      commitMessage: named.commitMessage ?? null,
      notes: named.notes ?? null,
      proofSkipped: named.proofSkipped ?? null,
    };
    if (named.notDone.length === 0) return ok({ ...state, work, test: named.test });
    const found = problem(errors, 'error_work_unfinished', { items: named.notDone.join('; ') });
    const refusal = { code: found.code, message: found.message, undone: named.notDone.length };
    return ok(new Jump('checked', { ...state, work, refusal, outputs: [] }));
  }
  const reason = named.replan;
  const { input, project, others, plan, slot, asked, instructions } = state;
  if (state.replan === null) {
    const replan = { reason, previous: plan.summary, slot, asked, instructions };
    return ok(new Jump('plan', { input, project, others, reason: state.reason, replan }));
  }
  const found = problem(errors, 'error_plan_rejected', { reason });
  return ok(await halted(ports, context, state, planRejectedText(reason), found));
}

/**
 * Records a refusal the implementer can act on.
 * @param state The state without the step's own fields.
 * @param found The problem.
 * @param outputs The end of each failed check's output, when checks refused it.
 * @returns The refused state.
 */
function refused(
  state: z.infer<typeof Slotted>,
  found: Problem,
  outputs: z.infer<typeof Refused>['outputs'] = [],
): z.infer<typeof Refused> {
  return { ...state, refusal: { code: found.code, message: found.message }, outputs };
}

/**
 * Proves a fix's named test fails on the base commit, for a card with one of the project's bug labels or a fix whose plan names a test; a feature's new test has nothing to fail on. A test that passes there, or could not run, is refused with a sentence the implementer can act on.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The implemented state.
 * @param signal Stops the test.
 * @returns The state with the fact, or the stop.
 */
export async function proved(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Implemented>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Proved> | z.infer<typeof Refused>, CallFailure>> {
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const { test, ...rest } = state;
  const bugLabels = new Set(project.value.bugLabels.map((label) => label.toLowerCase()));
  const bug = state.input.item.labels.some((label) => bugLabels.has(label.toLowerCase()));
  const fix = state.plan.type.includes('fix') && state.plan.tests.length > 0;
  if (!bug && !fix) return ok({ ...state, proof: 'not_a_bug' });
  if (test === null) return ok(refused(rest, problem(errors, 'error_base_test_missing')));
  const exit = await ports.onBase(state.slot, test, signal);
  const verdict =
    !exit.ok || exit.value.timedOut || exit.value.exitCode === null
      ? 'unavailable'
      : exit.value.exitCode === 0
        ? 'passed'
        : 'failed';
  if (verdict === 'failed') return ok({ ...state, proof: 'fails_on_base' });
  const found = problem(errors, 'error_base_unproven', {
    test: test.name,
    outcome: verdict === 'passed' ? 'passes' : 'could not run',
  });
  return ok(refused(rest, found));
}

/**
 * Cuts a diff at the last line that fits the reviewer's limit.
 * @param text The diff.
 * @returns The diff, or its head, and whether it was cut.
 */
function bounded(text: string): z.infer<typeof Reviewable>['diff'] {
  if (text.length <= diffLimit) return { text, cut: false };
  const end = text.lastIndexOf('\n', diffLimit);
  return { text: text.slice(0, end > 0 ? end : diffLimit), cut: true };
}

/**
 * Lists the project's checks that apply to the change; the tree is read for the changed paths only when a check watches some.
 * @param ports The ports.
 * @param state The proved state.
 * @param signal Stops the read of the tree.
 * @returns The checks to run, or the failure to read the tree.
 */
async function applying(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
): Promise<Result<readonly ProjectCheck[], CallFailure>> {
  const { checks } = state.project;
  if (checks.every((check) => check.paths === undefined || check.paths.length === 0))
    return ok(checks);
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  return ok(dueChecks(checks, state.slot.path, tree.value.changed));
}

/**
 * Runs the checks that apply to the change, then each failed one on the base commit; a project whose checks all skip this change passes with none run.
 * @param ports The ports.
 * @param state The proved state.
 * @param signal Stops the checks.
 * @returns The outcome, or the failure to read the tree.
 */
async function checkedOutcome(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
): Promise<Result<VerifyOutcome, CallFailure>> {
  const due = await applying(ports, state, signal);
  if (!due.ok) return due;
  if (due.value.length === 0 && state.project.checks.length > 0)
    return ok({ verdict: 'passed', checks: [] });
  const ran = await runChecks(due.value, ports.checks(state.slot), signal);
  return ok(
    ran.verdict === 'failed'
      ? await againstBase(ran, state.project.checks, ports.baseline(state.slot), signal)
      : ran,
  );
}

/** The check problems a refused verify is named by in place of `error_verify_failed`, since no change to the code fixes them: a command the checkout lacks, and a run's slot environment the worker could not get. */
const stoppingProblems: ReadonlySet<string> = new Set([
  'error_check_command_missing',
  'error_slot_environment_failed',
]);

/**
 * Runs the project's checks; only all passed, or no checks at all, goes on with the change's diff for the reviewer, and a refusal from the base proof passes through.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the read of the tree.
 * @returns The state with the outcome and the diff, the refusal, or the stop.
 */
export async function verified(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  if ('refusal' in state) return ok(state);
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const checked = await checkedOutcome(ports, state, signal);
  if (!checked.ok) return checked;
  const outcome = checked.value;
  const checks = outcome.checks.map(
    ({ name, verdict, exitCode, failsOnBase, advisory, seconds }) => ({
      name,
      verdict,
      exitCode,
      ...(failsOnBase === true ? { failsOnBase } : {}),
      ...(advisory === true ? { advisory } : {}),
      ...(seconds === undefined ? {} : { seconds }),
    }),
  );
  const verdict = outcome.verdict;
  if (verdict === 'passed' || verdict === 'no_checks') {
    const tree = await ports.tree(state.slot, signal);
    if (!tree.ok) return tree;
    return ok({ ...state, verify: { verdict, checks }, diff: bounded(tree.value.text) });
  }
  const named = checks
    .filter(
      (check) =>
        check.verdict !== 'passed' && check.failsOnBase !== true && check.advisory !== true,
    )
    .map((check) => `${check.name} (${check.verdict})`)
    .join(', ');
  const outputs = outcome.checks.flatMap(({ name, output, failsOnBase, advisory, seconds }) =>
    output === undefined || output === '' || failsOnBase === true || advisory === true
      ? []
      : [{ check: name, tail: output, ...(seconds === undefined ? {} : { seconds }) }],
  );
  const { proof: _proof, test: _test, ...slotted } = state;
  const stopped = outcome.checks.find(
    (check) => check.problem !== undefined && stoppingProblems.has(check.problem.code),
  )?.problem;
  const found = stopped ?? problem(errors, 'error_verify_failed', { checks: named });
  return ok({ ...refused(slotted, found, outputs), verify: { verdict, checks } });
}

/** What the reviewer answers: its findings, or what kept it from reading the change. */
const ReviewAnswer = z.union([
  Findings.pick({ findings: true }),
  z.strictObject({ unreviewed: z.string().min(1).max(1000) }),
]);

/**
 * Reads the reviewer's findings; a reviewer that could not read the change skips the bouncer, so its word is recorded as a round with no review and never dropped, and a second review of a small change that finds nothing skips it too, keeping the first round's risk, since the bouncer would only rate the change again.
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
  const { diff, ...verified } = state;
  if ('findings' in listed) {
    const risk = keptRisk(verified.rounds, diff, listed.findings.length);
    if (risk === undefined) return ok({ ...verified, findings: listed.findings });
    const clean = { findings: [], upheld: [], dropped: [], unreviewed: null, risk };
    return ok(new Jump('round', { ...verified, ...clean }));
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

const Verdicts = z.strictObject({
  upheld: z.array(z.string()),
  dropped: z.array(z.strictObject({ id: z.string(), reason: z.string().min(1) })),
  own: z.array(Finding).max(20).default([]),
  risk: BouncerRisk.shape.level,
  riskReason: BouncerRisk.shape.reason,
});

/**
 * The bouncer's verdict shape for one round: every reviewer finding must be upheld or dropped by its id, so one left out goes back to the bouncer instead of counting as dropped.
 * @param ids The ids of the reviewer's findings.
 * @returns The schema.
 */
function verdictsFor(ids: readonly string[]) {
  return Verdicts.superRefine((value, check) => {
    const named = new Set([...value.upheld, ...value.dropped.map((entry) => entry.id)]);
    for (const id of ids)
      if (!named.has(id))
        check.addIssue({
          code: 'custom',
          path: ['upheld'],
          message: `${id} is neither upheld nor dropped`,
        });
  });
}

/**
 * Reads the bouncer's verdicts: a finding it upheld stays, one it dropped goes with the reason recorded, so a finding it did not reproduce never holds the loop open, the problems it found itself are upheld beside the reviewer's, and its risk of the change as it will ship is kept for the verifier; a reply that leaves a finding or the risk out goes back to the bouncer.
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
  const read = reread('bounce', reply, verdictsFor(ids), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: verdicts, state } = read.value;
  const kept = new Set(verdicts.upheld);
  const reasons = new Map(verdicts.dropped.map((entry) => [entry.id, entry.reason]));
  const findings = state.findings;
  const taken = new Set(ids);
  const own = verdicts.own.map((finding) =>
    taken.has(finding.id) ? { ...finding, id: `bouncer-${finding.id}` } : finding,
  );
  const upheld = [...findings.filter((finding) => kept.has(finding.id)), ...own];
  const dropped = findings
    .filter((finding) => !kept.has(finding.id))
    .map((finding) => ({
      finding,
      reason: reasons.get(finding.id) ?? 'The bouncer upheld neither this nor dropped it.',
    }));
  const risk = { level: verdicts.risk, reason: verdicts.riskReason };
  return ok({ ...state, upheld, dropped, unreviewed: null, risk });
}

/**
 * Records the round's facts against the slot's tree as it is now; the local step after it decides.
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
  const { findings: _findings, upheld, dropped, unreviewed, risk, ...rest } = state;
  const facts = {
    round: state.rounds.length + 1,
    changedPaths: [...tree.value.changed],
    diffLines: tree.value.diffLines,
    fingerprint: tree.value.fingerprint,
    upheld,
    dropped,
    reReviewed: true,
    unreviewed,
    ...(risk === undefined ? {} : { risk }),
  };
  return ok({ ...rest, rounds: [...state.rounds, facts] });
}
