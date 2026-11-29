import type { LabelGroup, RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import type { Step } from '../steps/define';
import { owe } from './owe';

/** Who a card waits on, as its label says: Edgar working it, a person, or something outside both, such as a pace limit. */
const owners = {
  working: 'edgar:working',
  person: 'edgar:needs-human',
  outside: 'edgar:waiting',
} as const satisfies Record<string, string>;

/** The start every stage label shares; one stage label at a time is on a card, and only while that stage runs. */
const stagePrefix = 'edgar:stage:';

/** What the board says of a card: who it waits on, or nobody, and the stage running on it, or none. */
export interface Board {
  readonly owner: keyof typeof owners | null;
  readonly stage: string | null;
}

/** The part of a run's settings that names the tracker its card's writes go to. */
const RunTracker = z.object({ tracker: z.string().min(1) });

/**
 * What a step starting says on the board: an agent at work, or a check that takes minutes, names its stage, with Edgar working the card; a quick step says nothing, so the label stays that of the stage before it.
 * @param step The step starting.
 * @returns The board, or undefined when the step changes nothing.
 */
export function boardOfStep(step: Step<unknown, unknown>): Board | undefined {
  const long =
    step.kind === 'agent' ||
    (step.kind === 'remote' && 'runSeconds' in step && step.runSeconds !== undefined);
  return long ? { owner: 'working', stage: step.name } : undefined;
}

/**
 * What a run that starts waiting says on the board: a person, something outside both for a time wait, and nobody for a signal, such as a pull request open for review; no stage runs while it waits.
 * @param waitingOn What the run waits on.
 * @returns The board.
 */
export function boardOfWait(waitingOn: 'person' | 'signal' | 'time'): Board {
  const owner = { person: 'person', time: 'outside', signal: null } as const;
  return { owner: owner[waitingOn], stage: null };
}

/**
 * What a run that ends says on the board: a failed run waits on a person, and any other ending on nobody; no stage runs.
 * @param status How it ended.
 * @returns The board.
 */
export function boardOfEnd(status: 'succeeded' | 'failed' | 'cancelled'): Board {
  return { owner: status === 'failed' ? 'person' : null, stage: null };
}

/**
 * The two label groups a board sets: who the card waits on, among the owner labels, and the stage running, among every stage label.
 * @param board The board.
 * @returns Each group's slot and value.
 */
function groupsOf(board: Board): readonly { readonly slot: string; readonly group: LabelGroup }[] {
  const owner = board.owner === null ? [] : [owners[board.owner]];
  const stage = board.stage === null ? [] : [`${stagePrefix}${board.stage}`];
  return [
    { slot: 'labels:owner', group: { on: owner, off: Object.values(owners) } },
    { slot: 'labels:stage', group: { on: stage, off: [], prefix: stagePrefix } },
  ];
}

/**
 * Owes the labels that say on a run's card who it waits on and which stage runs, as earlier versions labelled cards, in the transaction that moves the run; a group already owed with the same value owes nothing more, and a run with no card or no tracker, that answers a question asked on a card another run works, or that is one part of a change whose planning run labels the card, owes nothing.
 * @param open The transaction that moves the run.
 * @param run The run.
 * @param board What the card should say.
 * @returns Once owed or skipped.
 */
export async function showBoard(
  open: DatabaseTransaction,
  run: RunId,
  board: Board,
): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select(['ticket', 'settings', 'trigger_key'])
    .where('id', '=', run)
    .executeTakeFirst();
  const settings = RunTracker.safeParse(row?.settings);
  if (row === undefined || row.ticket === null) return;
  if (row.trigger_key.startsWith('answer:') || row.trigger_key.startsWith('part:')) return;
  if (!settings.success || settings.data.tracker === 'none') return;
  const extension = settings.data.tracker;
  for (const { slot, group } of groupsOf(board)) {
    const desired = JSON.stringify(group);
    const owed = await open
      .selectFrom('owed_writes')
      .select(['desired', 'status'])
      .where('extension', '=', extension)
      .where('target', '=', row.ticket)
      .where('slot', '=', slot)
      .executeTakeFirst();
    if (owed?.desired === desired && owed.status !== 'failed') continue;
    await owe(open, { extension, target: row.ticket, slot, desired, runId: run });
  }
}
