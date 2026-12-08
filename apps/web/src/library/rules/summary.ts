import { declinedRun, type OutputOf, type RunState } from '@edgar/contracts';
import { formatCents, type ShownState } from '@edgar/ui/data-display';
import type { Happened, RunSummary, StageProgress } from '@edgar/ui/screens';
import { agoOf, startedOf } from './format';
import { starterOf, ticketOf } from './runs';

/** The word each engine state reads as beside a run. */
const stateLabel = {
  pending: 'Queued',
  claimed: 'Starting',
  running: 'Running',
  waiting: 'Waiting',
  succeeded: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
  parked: 'Parked',
} as const satisfies Record<RunState, string>;

/**
 * Reads the state a run is shown in: its engine state, or `declined` when it ended because Edgar declined its card or only answered it.
 * @param detail The run.
 * @returns The state its chip and mark show.
 */
export function shownStateOf(detail: OutputOf<'runsGet'>): ShownState {
  return declinedRun(detail.state, detail.failureCode) ? 'declined' : detail.state;
}

/** The workflow whose steps the page names in plain words. */
export const cardWorkflow = 'card.to-pr';

/** card.to-pr's steps in plain words, by the step names the server sends. */
const cardSteps: ReadonlyMap<string, string> = new Map([
  ['seen', 'Saw the card'],
  ['recent', 'Read the pull requests merged or closed lately'],
  ['open', 'Read the open pull requests'],
  ['stage-triage', 'Checked the triage settings'],
  ['triage', 'Decided whether to work on it'],
  ['confirmed', "Checked triage's facts"],
  ['triaged', 'Read the triage'],
  ['triage-wait', 'Waited for an earlier run to plan'],
  ['triage-again', 'Read the other runs again'],
  ['named-wait', 'Waited for the earlier run triage named'],
  ['named-again', 'Checked the earlier run triage named again'],
  ['plan-ask', 'Asked you to decide before the plan'],
  ['plan-answered', 'Read your decision'],
  ['plan-wait', 'Waited for the time the plan needs'],
  ['plan', 'Wrote the plan'],
  ['planned', 'Froze the plan'],
  ['plan-open', 'Read the open pull requests again'],
  [
    'plan-overlap',
    'Checked that no earlier run or open pull request already makes the same change',
  ],
  [
    'plan-overlap-wait',
    'Waited for an earlier run or open pull request that may make the same change',
  ],
  ['plan-overlap-again', 'Checked the earlier runs and open pull requests again'],
  ['slot', 'Made a fresh checkout'],
  ['stage-implement', 'Checked the implement settings'],
  ['approve-implement', 'Asked you to approve the implement'],
  ['approved-implement', 'Read your approval'],
  ['implement', 'Implement'],
  ['implemented', 'Read the change'],
  ['base', 'Checked the test fails before the fix'],
  ['verify', 'Ran the checks'],
  ['checked', 'Read the checks'],
  [
    'early-landed',
    'Checked that no pull request, open or merged or closed lately, makes the same change',
  ],
  ['early-overlap', 'Checked that no other run already makes the same change'],
  ['early-wait', 'Waited for another change that changes the same lines differently'],
  ['early-again', 'Checked the other runs again'],
  ['blocked', 'Asked you how to go on'],
  ['unblocked', 'Read your answer'],
  ['stage-review', 'Checked the review settings'],
  ['approve-review', 'Asked you to approve the review'],
  ['approved-review', 'Read your approval'],
  ['review', 'Review'],
  ['reviewed', 'Listed the findings'],
  ['stage-bounce', 'Checked the reproduction settings'],
  ['approve-bounce', 'Asked you to approve the reproduction'],
  ['approved-bounce', 'Read your approval'],
  ['bounce', 'Reproduce the findings'],
  ['bounced', 'Kept the findings that reproduce'],
  ['round', 'Compared the round with the last one'],
  ['decided', 'Chose to review again or go on'],
  ['fix', 'Fix'],
  ['fixed', 'Read the fix'],
  ['park', 'Asked you about a stuck review'],
  ['answered', 'Read your answer'],
  ['stage-vet', 'Checked the final check settings'],
  ['approve-vet', 'Asked you to approve the final check'],
  ['approved-vet', 'Read your approval'],
  ['vet', 'Final check before the pull request'],
  ['vetted', 'Read what was not proved'],
  ['hold', 'Asked you to release it'],
  ['released', 'Read your release'],
  ['evidence', 'Collected evidence for the pull request'],
  [
    'landed',
    'Checked that no pull request, open or merged or closed lately, makes the same change',
  ],
  ['claim', 'Checked that no other run already makes the same change'],
  ['overlap-wait', 'Waited for another change that changes the same lines differently'],
  ['overlap-again', 'Checked the other runs again'],
  ['branch', 'Pushed the branch'],
  ['commit', 'Made the commit'],
  ['pace', 'Counted the pull requests opened lately'],
  ['pace-wait', 'Waited under the pull request limit'],
  ['pace-again', 'Counted again'],
  ['draft', 'Opened a draft pull request'],
  ['opened', 'Told the card the pull request is open'],
  ['ci-1', 'CI, first cycle'],
  ['ci-2', 'CI, second cycle'],
  ['ci-3', 'CI, third cycle'],
  ['ci-next', 'Moved on to the next CI cycle'],
  ['ci-fix', 'Fix the failing CI'],
  ['ci-fixed', 'Read the CI fix'],
  ['ci-verify', 'Ran the checks on the CI fix'],
  ['ci-push', 'Pushed the CI fix'],
  ['ci-again', 'Went back to CI'],
  ['ci-park', 'Asked you about failing CI'],
  ['ci-answered', 'Read your answer'],
  ['catch-up-merge', 'Merged the base branch in'],
  ['catch-up-merged', 'Read the merge'],
  ['catch-up', 'Resolve the conflicts'],
  ['caught-up', 'Read the resolution'],
  ['catch-up-park', 'Asked you about a conflict'],
  ['catch-up-answered', 'Read your answer'],
  ['pushed-slot', 'Checked out the revision a comment pushed'],
  ['pushed-next', 'Went back to CI for the revision'],
  ['revet-gate', 'Checked whether CI answers the final check'],
  ['revet', 'Final check again with CI'],
  ['revetted', 'Read the second final check'],
  ['ready', 'Marked the pull request ready'],
  ['ready-next', 'Went back to the merge wait if the pull request closed'],
  ['watch', 'Watching the pull request'],
  ['merge', 'Waiting for a merge'],
  ['merged', 'Told the card how the pull request closed'],
  ['deploy', 'Waiting for the deploy'],
  ['deployed', 'Told the card how the deploy went'],
  ['ended', 'Ended the run and told the card why'],
]);

/** pr.review's steps in plain words, by the step names the server sends. */
const pullSteps: ReadonlyMap<string, string> = new Map([
  ['slot', 'Checked out the pull request'],
  ['checked-out', 'Read the checkout'],
  ['verify', 'Ran the checks'],
  ['passed', 'Read the checks'],
  ['stage-review', 'Checked the review settings'],
  ['approve-review', 'Asked you to approve the review'],
  ['approved-review', 'Read your approval'],
  ['review', 'Review'],
  ['reviewed', 'Listed the findings'],
  ['stage-bounce', 'Checked the reproduction settings'],
  ['approve-bounce', 'Asked you to approve the reproduction'],
  ['approved-bounce', 'Read your approval'],
  ['bounce', 'Reproduce the findings'],
  ['bounced', 'Kept the findings that reproduce'],
  ['round', 'Recorded the review'],
  ['posted', 'Posted the review on the pull request'],
  ['noted', 'Posted the revised suggestions'],
  ['offered', 'Asked which findings to apply'],
  ['apply', 'Waiting for the author'],
  ['chosen', 'Read the answer'],
  ['discuss', 'Answer on the pull request'],
  ['discussed', 'Posted the answer'],
  ['catch-up', 'Checked out the newer commits'],
  ['caught-up', 'Read the newer commits'],
  ['fix', 'Apply the chosen findings'],
  ['fixed', 'Read the changes'],
  ['push', 'Pushed the changes'],
  ['handed', 'Handed the push to the run that opened the pull request'],
  ['threaded', 'Replied in the notes'],
  ['replied', 'Summed up on the pull request'],
  ['ended', 'Ended the run'],
]);

/** The workflows whose steps the page names in plain words, by workflow name. */
const stepNames: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  [cardWorkflow, cardSteps],
  ['pr.review', pullSteps],
]);

/**
 * Names a step in plain words when its workflow is card.to-pr or pr.review.
 * @param workflow The run's workflow.
 * @param name The step name, or any other text, which stays as it is.
 * @returns The plain words, else the name.
 */
function stepWords(workflow: string, name: string): string {
  return stepNames.get(workflow)?.get(name) ?? name;
}

/**
 * Names each step, with its round when the run ran a step of that name more than once, counted in run order: "Review, round 2". A step that ran once keeps its name alone.
 * @param workflow The run's workflow.
 * @param steps The run's steps in run order.
 * @returns The label of each step by its id.
 */
function roundLabels(
  workflow: string,
  steps: readonly { readonly id: string; readonly label: string }[],
): ReadonlyMap<string, string> {
  const runs = Map.groupBy(steps, (step) => step.label);
  return new Map(
    [...runs.values()].flatMap((same) =>
      same.map((step, index): [string, string] => {
        const words = stepWords(workflow, step.label);
        return [step.id, same.length > 1 ? `${words}, round ${index + 1}` : words];
      }),
    ),
  );
}

/**
 * Names the steps of a card.to-pr timeline in plain words, and gives every workflow's repeated steps their round; stage labels stay as the server sent them, which names each stage as its workflow declares it, or by its number on an older server.
 * @param workflow The run's workflow.
 * @param timeline The run's timeline, when it loaded.
 * @param heard What each finished wait heard, by step id, which replaces its name.
 * @returns The timeline to show.
 */
export function plainTimeline(
  workflow: string,
  timeline: OutputOf<'runsTimeline'> | undefined,
  heard: ReadonlyMap<string, string> = new Map(),
): OutputOf<'runsTimeline'> | undefined {
  if (timeline === undefined) return timeline;
  const labels = roundLabels(
    workflow,
    timeline.stages.flatMap((stage) => stage.steps),
  );
  return {
    ...timeline,
    stages: timeline.stages.map((stage) => ({
      ...stage,
      steps: stage.steps.map((step) => ({
        ...step,
        label: heard.get(step.id) ?? labels.get(step.id) ?? step.label,
      })),
    })),
  };
}

/** The short note at the current stage for what the run asks of a person. */
const needNote = {
  question: 'Asked a question',
  approval: 'Needs an approval',
} as const satisfies Record<'question' | 'approval', string>;

/** A stage with its steps, as the timeline names them. */
type NamedStage = {
  readonly label: string;
  readonly steps: readonly { readonly label: string }[];
};

/**
 * Finds the stage a failed or declined run stopped in, by the step the server says it stopped at, since its stage count still reads the last stage.
 * @param detail The run.
 * @param stages The timeline's stages.
 * @returns The stage's index, or -1 when the run did not stop or no stage holds that step.
 */
export function stoppedIndexOf(
  detail: Pick<OutputOf<'runsGet'>, 'stoppedAt'>,
  stages: readonly NamedStage[],
): number {
  const step = detail.stoppedAt?.toLowerCase();
  if (step === undefined) return -1;
  return stages.findIndex(
    (stage) =>
      stage.label.toLowerCase() === step ||
      stage.steps.some((row) => row.label.toLowerCase() === step),
  );
}

/**
 * Lists the stages and finds the one the run is on: the first that is not done, else the last.
 * @param detail The run.
 * @param timeline The run's timeline, when it loaded.
 * @returns The stage progress.
 */
export function stagesOf(
  detail: OutputOf<'runsGet'>,
  timeline: OutputOf<'runsTimeline'> | undefined,
): StageProgress {
  const stages = timeline?.stages ?? [];
  const open = stages.findIndex((stage) => stage.state !== 'done');
  const stopped = stoppedIndexOf(detail, stages);
  const waits = detail.state === 'waiting' || detail.needs !== null;
  return {
    names: stages.map((stage) => stage.label),
    current: stopped !== -1 ? stopped : open === -1 ? Math.max(stages.length - 1, 0) : open,
    tone: waits ? 'wait' : 'run',
    note: detail.needs === null ? undefined : needNote[detail.needs],
  };
}

/**
 * Lists the steps that finished, newest first, each with how long ago it ended.
 * @param detail The run.
 * @param timeline The run's timeline, when it loaded.
 * @param now The moment the page is drawn.
 * @returns At most five finished steps.
 */
function happenedOf(
  detail: OutputOf<'runsGet'>,
  timeline: OutputOf<'runsTimeline'> | undefined,
  now: Date,
): readonly Happened[] {
  const start = detail.startedAt;
  if (start === null || timeline === undefined) return [];
  return timeline.stages
    .flatMap((stage) => stage.steps)
    .flatMap((step) =>
      step.state === 'done' && step.span !== undefined ? [{ step, end: step.span.end }] : [],
    )
    .sort((a, b) => b.end - a.end)
    .slice(0, 5)
    .map(({ step, end }) => ({
      text: step.label,
      ago: agoOf(new Date(Date.parse(start) + end * 1000).toISOString(), now),
    }));
}

/**
 * Maps a run to the panel beside Home or a question; a card.to-pr run's steps and current step read in plain words, and stages as the server labels them.
 * @param detail The run.
 * @param sent The run's timeline as the server sent it, when it loaded.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The run summary.
 */
export function summaryOf(
  detail: OutputOf<'runsGet'>,
  sent: OutputOf<'runsTimeline'> | undefined,
  now: Date,
  zone: string,
): RunSummary {
  const timeline = plainTimeline(detail.workflow, sent);
  const stages = stagesOf(detail, timeline);
  return {
    key: detail.runId,
    ticket: ticketOf(detail).label,
    ticketHref: ticketOf(detail).href,
    title: detail.title,
    goal: stepWords(detail.workflow, detail.detail),
    status: {
      state: shownStateOf(detail),
      label: shownStateOf(detail) === 'declined' ? 'Declined' : stateLabel[detail.state],
      stage:
        stages.names[stages.current] ?? `Stage ${detail.stage.current} of ${detail.stage.total}`,
    },
    startedBy: starterOf(detail),
    started: startedOf(detail.createdAt, now, zone),
    cost: detail.costCents === null ? undefined : formatCents(detail.costCents),
    stages,
    happened: happenedOf(detail, timeline, now),
  };
}
