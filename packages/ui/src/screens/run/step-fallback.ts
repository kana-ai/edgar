import { formatDuration, type TileTone } from '#ui/data-display/index';
import type { TimelineStage, TimelineState, TimelineStep } from '#ui/timeline/index';
import type { RunPage, StepDetail, StepMark } from './types';

const TONE = {
  done: undefined,
  stopped: undefined,
  live: undefined,
  failed: 'bad',
  waiting: 'wait',
  todo: 'todo',
} as const satisfies Record<TimelineState, TileTone | undefined>;

const KIND = { model: 'model', tool: 'tool', commit: 'branch' } as const satisfies Record<
  TimelineStep['kind'],
  StepMark
>;

const facts = (row: TimelineStage | TimelineStep): StepDetail['properties'] =>
  row.span === undefined
    ? [{ label: 'Started', value: 'Not yet' }]
    : [
        { label: 'Started', value: `+${formatDuration(row.span.start)}` },
        { label: 'Took', value: formatDuration(row.span.end - row.span.start) },
      ];

/** The details the run sent for a row, else a plain panel: what it is, when it ran, how long. */
const baseOf = (page: RunPage, id: string): StepDetail | undefined => {
  const given = page.steps[id];
  if (given !== undefined) return given;
  for (const stage of page.stages) {
    if (stage.id === id) {
      return {
        tile: { tone: TONE[stage.state] ?? 'stage', mark: stage.number },
        title: stage.label,
        sub: `Stage ${stage.number}`,
        properties: facts(stage),
        blocks: [],
      };
    }
    const step = stage.steps.find((s) => s.id === id);
    if (step !== undefined) {
      return {
        tile: {
          tone: TONE[step.state] ?? (step.kind === 'model' ? 'model' : 'tool'),
          mark: KIND[step.kind],
        },
        title: step.label,
        sub: stage.label,
        properties: facts(step),
        blocks: [],
      };
    }
  }
  return undefined;
};

/** The panel of a stage or step: the details the run sent, else a plain one, with the step's model requests and more blocks when they loaded. */
export const detailOf = (page: RunPage, id: string | undefined): StepDetail | undefined => {
  if (id === undefined) return undefined;
  const base = baseOf(page, id);
  if (base === undefined) return undefined;
  const requests = page.requests?.[id];
  const blocks = page.blocks?.[id] ?? [];
  return {
    ...base,
    blocks: [...base.blocks, ...blocks],
    ...(requests === undefined ? {} : { requests }),
  };
};
