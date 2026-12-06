import { z } from 'zod';
import { Cursor, Identifier, Instant, Limit, ProjectSlug, Version, WebLink } from './fields';

/** A repository on a forge, as "owner/name". */
const Repository = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/);

/** The engine's run states, which the interface shows as they are. */
export const RunState = z.enum([
  'pending',
  'claimed',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
  'parked',
]);

/** A parsed run state. */
export type RunState = z.output<typeof RunState>;

/** The codes a run ends with when Edgar declined its card, or declined it because another part of its change was declined, only answered a card of an outside author, or found its change already made by another open run. */
const declinedCodes: ReadonlySet<string> = new Set([
  'error_flow_declined',
  'error_flow_followed',
  'error_flow_read_only',
  'error_change_covered',
]);

/**
 * Whether a run reads as declined rather than stopped or failed: it was cancelled with one of the codes Edgar ends a declined or only-answered card with; a run that failed with them, such as one a team-only guard refused, stays failed.
 * @param state The run's state.
 * @param failureCode The code of the problem that ended it, if any.
 * @returns Whether to show it as declined.
 */
export function declinedRun(state: RunState, failureCode: string | null | undefined): boolean {
  return state === 'cancelled' && failureCode != null && declinedCodes.has(failureCode);
}

/** What a run came to beyond its state: `review` its pull request waits on a person to merge it, `deploying` its pull request merged and it waits for the fix to run where the project deploys, `merged` or `closed` a person merged or closed it, `declined` Edgar declined its card, and `replaced` a newer revision of its ticket took over. */
export const RunOutcome = z.enum([
  'review',
  'deploying',
  'merged',
  'closed',
  'declined',
  'replaced',
]);

/** A parsed run outcome. */
export type RunOutcome = z.output<typeof RunOutcome>;

/** One row of a run list; `ticket` is the tracker's id that filters and the ticket's other runs go by, `ticketKey` the short name people know the card by, such as ENG-412, when the run or another run of its ticket kept one, `ticketUrl` the ticket's page in its tracker, when one of them stored it, `source` what started the run, the first word of its trigger key (`linear`, `revise`, `retry`), `origin` for a retry the source of its ticket's first run, such as `google-cloud-logging`, `sourceName` and `originName` what people call those sources, such as Cloud Logging, when their extension declares a title, `revision` which revision of its ticket the run is, from 1, `outcome` what the run came to, when that says more than its state, `stoppedAt` the step a failed run stopped at, `waitingSince` when a wait on a person began, `onBehalf` the person whose request the card is, `ticketOwner` the person the card belongs to in its tracker, its assignee or else its creator, `pullUrl` the pull request the run opened, once it opened one, the one a revision of it works on and pushes to, or the one a card that asked only for a review had it review, `branch` the git branch the run works on, once it made one, and `costCents` and `budgetCents` what the run spent and its cap, estimated at API list prices; both are null unless the reader is an Admin, and the cap is also null when the run has none. */
export const RunListItem = z.strictObject({
  runId: Identifier,
  version: Version,
  state: RunState,
  ticket: z.string().max(40),
  ticketKey: z.string().min(1).max(40).optional(),
  ticketUrl: WebLink.optional(),
  source: z.string().max(40),
  origin: z.string().min(1).max(40).optional(),
  sourceName: z.string().min(1).max(60).optional(),
  originName: z.string().min(1).max(60).optional(),
  revision: z.number().int().min(1).optional(),
  title: z.string().max(200),
  detail: z.string().max(300),
  needs: z.enum(['question', 'approval']).nullable(),
  who: z.string().max(120),
  project: ProjectSlug,
  stage: z.strictObject({ current: z.number().int().min(0), total: z.number().int().min(0) }),
  costCents: z.number().int().min(0).nullable(),
  budgetCents: z.number().int().min(0).nullable(),
  elapsedSeconds: z.number().min(0),
  createdAt: Instant,
  startedAt: Instant.nullable(),
  finishedAt: Instant.nullable(),
  outcome: RunOutcome.optional(),
  stoppedAt: z.string().max(120).optional(),
  waitingSince: Instant.optional(),
  onBehalf: z.string().min(1).max(200).optional(),
  ticketOwner: z
    .strictObject({ name: z.string().min(1).max(200), role: z.enum(['assignee', 'creator']) })
    .optional(),
  pullUrl: WebLink.optional(),
  branch: z.string().min(1).max(255).optional(),
});

/** A parsed run list row. */
export type RunListItem = z.output<typeof RunListItem>;

/** Home's open groups: `waiting` waits on a person, `running` is claimed, running or waiting on a signal or a time, and `queued` waits for a worker. */
const RunPhase = z.enum(['waiting', 'running', 'queued', 'finished']);

/** Up to 100 run ids joined by commas, as a query string can carry them. */
const RunIds = z
  .string()
  .max(3_699)
  .regex(/^[0-9a-f-]{36}(?:,[0-9a-f-]{36}){0,99}$/i);

/** The filters and page of a run list: `ids` keeps only the runs named, chat runs included, `startedBy` keeps the runs the signed-in member (`me`) or the member with that email started, `repository` the runs whose ticket names that repository (`owner/name#12`), `search` the runs whose ticket, card key or title holds that text in any case, `ticketOwner` the runs whose card belongs to the person of that name, `since` the runs created at or after that time, and `offset` skips that many runs, so a page can be reached by its number. */
export const RunsQuery = z.strictObject({
  ids: RunIds.optional(),
  state: RunState.optional(),
  phase: RunPhase.optional(),
  startedBy: z.union([z.literal('me'), z.email().max(320)]).optional(),
  project: ProjectSlug.optional(),
  ticket: z.string().max(40).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  ticketOwner: z.string().trim().min(1).max(200).optional(),
  repository: Repository.optional(),
  since: Instant.optional(),
  finishedSince: Instant.optional(),
  cursor: Cursor.optional(),
  offset: z.coerce.number<string | number>().int().min(0).max(100_000).optional(),
  limit: Limit,
});

const Count = z.number().int().min(0);

/** How many runs match the filters other than `state` and `phase`, in all and in each group the run list tabs show: `queued` is pending, `running` and `waiting` are the Home groups, `failed` is the failed state. */
const RunCounts = z.strictObject({
  all: Count,
  queued: Count,
  running: Count,
  waiting: Count,
  failed: Count,
});

/** A page of runs; `nextCursor` is null on the last page, `total` counts every run the query matches, `counts` what each tab would match, and `projects` names every live project the caller can see, so a filter can offer them; an archived project keeps its runs readable but is not named. */
export const RunPage = z.strictObject({
  runs: z.array(RunListItem).max(200),
  nextCursor: Cursor.nullable(),
  total: Count,
  counts: RunCounts,
  projects: z.array(ProjectSlug).max(200),
});

const QuestionOption = z.strictObject({
  optionId: z.string().max(40),
  label: z.string().max(200),
});

/** A question a run asks a person, with the option it recommends. */
export const OpenQuestion = z.strictObject({
  questionId: Identifier,
  prompt: z.string().max(2000),
  options: z.array(QuestionOption).max(5),
  recommendation: z.string().max(40).nullable(),
});

/** A side effect waiting for a person's approval. */
export const OpenApproval = z.strictObject({
  approvalId: Identifier,
  version: Version,
  action: z.string().max(200),
  reason: z.string().max(2000),
});

/** Why the watch a run waits on cannot check it, once that failed many passes in a row: which watch, the stage that failed, the problem's code when one said why, and when it was kept; the run page shows it while the run still waits on that watch. */
const WaitProblem = z.strictObject({
  watch: z.enum(['pull', 'deploy']),
  stage: z.string().max(40),
  code: z.string().max(80).optional(),
  at: Instant,
});

/** A question a run asked at one of its steps, keyed by that step, with the answer once one came: the person's words, else the label of the option they chose. */
export const AskedQuestion = z.strictObject({
  stepId: Identifier,
  prompt: z.string().max(2000),
  askedAt: Instant,
  answer: z.strictObject({ text: z.string().max(4000), at: Instant }).optional(),
});

/** One run with what the run page header needs; `failureCode` is the code of the problem that ended it, such as `error_flow_declined` when Edgar declined the card, and `asked` every question it asked, oldest first. */
export const RunDetail = z.strictObject({
  ...RunListItem.shape,
  workflow: z.string().max(120),
  failure: z.string().max(2000).nullable(),
  failureCode: z
    .string()
    .max(80)
    .regex(/^error_[a-z0-9_]+$/)
    .optional(),
  retryOf: Identifier.nullable(),
  question: OpenQuestion.nullable(),
  approval: OpenApproval.nullable(),
  waitProblem: WaitProblem.optional(),
  asked: z.array(AskedQuestion).max(50).optional(),
});

/** A run to retry from a stage; the new run is returned. */
export const RetryInput = z.strictObject({
  runId: Identifier,
  expectedVersion: Version,
  fromStage: z.number().int().min(1).optional(),
});

/** A failed card write-back to send again, by its id. */
export const WriteResendInput = z.strictObject({ writeId: Identifier });

/** Where a resent write-back stands: owed again, or as it was when it had not failed. */
export const WriteChange = z.strictObject({
  writeId: Identifier,
  status: z.enum(['owed', 'sending', 'settled', 'failed']),
});

/** A run to send back to an earlier stage. */
export const ReturnInput = z.strictObject({
  runId: Identifier,
  expectedVersion: Version,
  toStage: z.number().int().min(1),
});

/** A run to stop, with an optional reason; quiet stops it without a word to its card, its thread or whoever started it, for clearing out runs nobody needs any more. */
export const CancelInput = z.strictObject({
  runId: Identifier,
  expectedVersion: Version,
  reason: z.string().max(500).optional(),
  quiet: z.boolean().optional(),
});

/** A finished run to delete, at the version the person read. */
export const DeleteInput = z.strictObject({ runId: Identifier, expectedVersion: Version });

/** A run to replay; the new run is returned. */
export const ReplayInput = z.strictObject({ runId: Identifier, expectedVersion: Version });

/** The run a delete removed. */
export const RunDeleted = z.strictObject({ runId: Identifier });

/** An answer to a question: an option, an instruction, or an option with an instruction beside it. */
export const AnswerInput = z
  .strictObject({
    questionId: Identifier,
    optionId: z.string().max(40).optional(),
    text: z.string().trim().min(1).max(4000).optional(),
  })
  .refine((answer) => answer.optionId !== undefined || answer.text !== undefined, {
    message: 'answer with an option, an instruction, or both',
  });

/** A decision on an approval, bound to the version that was shown. */
export const DecisionInput = z.strictObject({
  approvalId: Identifier,
  expectedVersion: Version,
  decision: z.enum(['approve', 'deny']),
  reason: z.string().max(500).optional(),
});

/** What an action changed: the run and its new version. */
export const RunChange = z.strictObject({ runId: Identifier, version: Version });
