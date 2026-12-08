import { type StageCap } from '@edgar/engine';
import {
  ApproveAnswer,
  AskAnswer,
  DecideAnswer,
  HeldAnswer,
  HoldAnswer,
  ParkAnswer,
  RetryAnswer,
} from '../shared/state';

/** The name card.to-pr runs under. */
export const cardWorkflow = 'card.to-pr';

/**
 * The claim cap that keeps at most `triage_concurrency` card runs in triage at once: held runs with no step past stage 0, where triage and its question are.
 * @param limit The most card runs in triage at once.
 * @returns The stage cap the engine claims under.
 */
export function triageCap(limit: number): StageCap {
  return { workflow: cardWorkflow, below: 1, limit };
}

/** The agents card.to-pr runs, by role; each names an AGENT.md in the workspace. */
export const cardAgents = {
  triage: 'triage',
  analyze: 'analyst',
  plan: 'planner',
  implement: 'implementer',
  review: 'reviewer',
  bounce: 'bouncer',
  fix: 'fixer',
  verify: 'verifier',
  catchUp: 'merger',
} as const satisfies Record<string, string>;

/** The answer each person wait of card.to-pr reads, by wait step, so an answer is checked before it is kept. */
export const cardAnswers = {
  ask: AskAnswer,
  'plan-ask': DecideAnswer,
  blocked: RetryAnswer,
  park: ParkAnswer,
  hold: HoldAnswer,
  'ci-park': RetryAnswer,
  'catch-up-park': RetryAnswer,
  'approve-implement': ApproveAnswer,
  'approve-review': ApproveAnswer,
  'approve-bounce': ApproveAnswer,
  'approve-vet': ApproveAnswer,
  held: HeldAnswer,
};

/** How long a held draft's question waits before its one reminder. */
export const heldRemindSeconds = 3 * 24 * 60 * 60;

/** How long a run waits for a person to merge or close its pull request, past the run's deadline, so a team member's comments revise it all that time. */
export const mergeWaitSeconds = 14 * 24 * 60 * 60;

/** How long the pull watcher may take to check a waiting run, at most: its check interval, so a kept end is never sooner than one check from now. */
export const watchPassSeconds = 60;

/** How often the run that planned a change across repositories reads again whether the other members merged, once its own pull request merged first. */
export const partsPollSeconds = 60 * 60;

/** How long the evidence step may run, under the run's lease: a stack's health check and a browser taking each screenshot can take minutes. */
export const evidenceSeconds = 25 * 60;

/** How long every evidence provider may take together, less than the step that asks them, so the step always answers. */
export const collectSeconds = 20 * 60;

/** How long a run waits for its merged fix to run before the engine gives up; past the longest `wait_days` a project can name, so the deploy watch says it is overdue first. */
export const deployWaitSeconds = 30 * 24 * 60 * 60;
