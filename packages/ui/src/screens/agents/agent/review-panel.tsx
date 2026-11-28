import type { ReactNode } from 'react';
import {
  CommandWell,
  diffLines,
  FileDiffView,
  type SaveStep,
  SaveSteps,
} from '#ui/screens/config-edit/index';
import type { InstructionsEdit, StandingAgent } from '#ui/screens/agents/types';

const stepsOf = (file: string, state: InstructionsEdit['state']): readonly SaveStep[] => {
  const names = [`Write ${file}`, 'Run edgar doctor', 'Reload agents'];
  const marks = {
    ready: [{ mark: 'todo' }, { mark: 'todo' }, { mark: 'todo' }],
    saving: [{ mark: 'done', note: 'done' }, { mark: 'go', note: 'checking' }, { mark: 'todo' }],
    refused: [
      { mark: 'done', note: 'put back' },
      { mark: 'fail', note: 'refused' },
      { mark: 'todo', note: 'not reached' },
    ],
  } as const satisfies Record<InstructionsEdit['state'], readonly Omit<SaveStep, 'label'>[]>;
  return marks[state].map((step, i) => ({ ...step, label: names[i] ?? '' }));
};

const LEAD = {
  ready: (
    <>
      Same as editing the file and running{' '}
      <code className="font-mono text-[11.5px]">edgar doctor</code>. Rounds already working keep the
      old instructions; the next round reads the new ones.
    </>
  ),
  saving: <>Checking the new instructions. Nothing reloads until the check passes.</>,
  refused: (
    <>
      <b className="font-medium text-ink">Not saved.</b> edgar doctor refused the change, so the
      file is back as it was and nothing reloaded. Your edit stays here to fix.
    </>
  ),
} as const satisfies Record<InstructionsEdit['state'], ReactNode>;

/** Beside the editor: the diff, what saving does, and what edgar doctor said. */
export const ReviewPanel = ({ agent, edit }: { agent: StandingAgent; edit: InstructionsEdit }) => (
  <aside
    aria-label="Review the change"
    className="flex w-105 min-h-0 shrink-0 flex-col overflow-hidden rounded-card bg-panel inset-ring inset-ring-line"
  >
    <header className="flex h-12 shrink-0 items-center ps-4">
      <h2 className="m-0 text-body font-medium text-ink">Review the change</h2>
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-1 pb-6">
      <p className="m-0 text-body text-text">{LEAD[edit.state]}</p>
      <FileDiffView diff={diffLines(agent.instructions, edit.draft, 1)} file={agent.file} />
      <SaveSteps heading="When you save" steps={stepsOf(agent.file, edit.state)} />
      {edit.doctor === undefined ? null : (
        <CommandWell heading="edgar doctor" lines={edit.doctor} />
      )}
    </div>
  </aside>
);
