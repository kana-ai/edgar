import type { OutputOf } from '@edgar/contracts';
import type { RunPage, StepBlock } from '@edgar/ui/screens';
import type { TimelineStage } from '@edgar/ui/timeline';
import { clockOf } from './format';
import { askedOf } from './prompt';
import { statusOf } from './runs';
import { cardWorkflow, shownStateOf } from './summary';

/** What the header says while a run waits on no person, by the name of the step that waits. */
const signalWaits: ReadonlyMap<string, string> = new Map([
  ['merge', 'Waiting for a merge'],
  ['deploy', 'Waiting for the deploy'],
  ['pace-wait', 'Waiting under the pull request limit'],
  ['plan-wait', 'Waiting for the time the plan needs'],
]);

/**
 * Reads the header's chip: waiting on you only for a question or an approval, ready for review while the pull request waits on a merge, and otherwise what the waiting step waits for, as a run that is still going.
 * @param detail The run.
 * @param timeline The run's timeline as the server sent it, when it loaded.
 * @returns The chip's state and, for a wait on no person, its words.
 */
export function headerStatusOf(
  detail: OutputOf<'runsGet'>,
  timeline: OutputOf<'runsTimeline'> | undefined,
): RunPage['status'] {
  if (detail.state !== 'waiting' || detail.question !== null || detail.approval !== null) {
    return { state: shownStateOf(detail) };
  }
  if (detail.outcome === 'review') return statusOf(detail);
  const step = timeline?.stages
    .flatMap((stage) => stage.steps)
    .find((row) => row.state === 'waiting');
  const words = step === undefined ? undefined : signalWaits.get(step.label);
  return { state: 'running', label: words ?? 'Waiting' };
}

/**
 * Says what a finished wait heard and when, as its step's name: the merge wait, or a held draft's question, which hears the pull request as the merge wait does, says the pull request merged or closed, the deploy wait until when it watched.
 * @param name The step's name.
 * @param outcome What the run came to.
 * @param at The clock the wait ended at.
 * @returns The words, or undefined for a step that is not a wait this names.
 */
function heardOf(name: string, outcome: OutputOf<'runsGet'>['outcome'], at: string) {
  if (name === 'deploy') return `Watched the deploy until ${at}`;
  if (name !== 'merge' && name !== 'held') return undefined;
  if (outcome === 'merged') return `Merged at ${at}`;
  return outcome === 'closed' ? `Closed unmerged at ${at}` : undefined;
}

/**
 * Names each finished wait of a card.to-pr run by what it heard, by step id.
 * @param detail The run.
 * @param timeline The run's timeline as the server sent it, when it loaded.
 * @param zone The zone clocks are shown in.
 * @returns The names by step id; empty for another workflow or a run that has not started.
 */
export function heardLabelsOf(
  detail: OutputOf<'runsGet'>,
  timeline: OutputOf<'runsTimeline'> | undefined,
  zone: string,
): ReadonlyMap<string, string> {
  const start = detail.startedAt;
  if (detail.workflow !== cardWorkflow || start === null || timeline === undefined)
    return new Map();
  return new Map(
    timeline.stages
      .flatMap((stage) => stage.steps)
      .flatMap((step): [string, string][] => {
        if (step.state !== 'done' || step.span === undefined) return [];
        const ended = new Date(Date.parse(start) + step.span.end * 1000).toISOString();
        const words = heardOf(step.label, detail.outcome, clockOf(ended, zone));
        return words === undefined ? [] : [[step.id, words]];
      }),
  );
}

/** The ids of the buttons a waiting step shows: open the question, or open the approval beside the run. */
type WaitAction = 'answer' | 'approval';

/**
 * Says in the panel of the waiting stage and of each waiting step in it what the run waits on, with a button that opens it.
 * @param detail The run.
 * @param stages The timeline's stages.
 * @returns The blocks by stage and step id, or undefined when the run waits on no one.
 */
export function waitBlocksOf(
  detail: OutputOf<'runsGet'>,
  stages: readonly TimelineStage[],
): RunPage['blocks'] {
  const stage =
    stages.find((row) => row.state === 'waiting') ?? stages.find((row) => row.state === 'live');
  if (stage === undefined) return undefined;
  const blocks: StepBlock[] | undefined =
    detail.question !== null
      ? [
          { kind: 'text', lead: 'Asked:', text: askedOf(detail.question.prompt).text },
          {
            kind: 'actions',
            actions: [
              { id: 'answer' satisfies WaitAction, label: 'Answer the question', primary: true },
            ],
          },
        ]
      : detail.approval !== null
        ? [
            { kind: 'text', lead: 'Waits on:', text: detail.approval.action },
            {
              kind: 'actions',
              actions: [
                {
                  id: 'approval' satisfies WaitAction,
                  label: 'Review the approval',
                  primary: true,
                },
              ],
            },
          ]
        : undefined;
  if (blocks === undefined) return undefined;
  const ids = [
    stage.id,
    ...stage.steps.filter((step) => step.state === 'waiting').map((step) => step.id),
  ];
  return Object.fromEntries(ids.map((id) => [id, blocks]));
}

/**
 * Says in the panel of each step that asked a person what it asked and, once answered, the answer and when; the step that waits on its question now says it through `waitBlocksOf` instead.
 * @param detail The run.
 * @param zone The zone clocks are shown in.
 * @returns The blocks by step id, or undefined when the run asked nothing before.
 */
export function askedBlocksOf(detail: OutputOf<'runsGet'>, zone: string): RunPage['blocks'] {
  const open = detail.question?.questionId;
  const entries = (detail.asked ?? [])
    .filter((asked) => asked.stepId !== open)
    .map((asked): [string, StepBlock[]] => [
      asked.stepId,
      [
        { kind: 'text', lead: 'Asked:', text: askedOf(asked.prompt).text },
        asked.answer === undefined
          ? { kind: 'text', text: 'Not answered.', quiet: true }
          : {
              kind: 'text',
              lead: `Answered at ${clockOf(asked.answer.at, zone)}:`,
              text: asked.answer.text,
            },
      ],
    ]);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}
