import type { OutputOf } from '@edgar/contracts';
import type { RunPage, StepBlock } from '@edgar/ui/screens';
import type { TimelineStage } from '@edgar/ui/timeline';
import { askedOf } from './prompt';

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
