import { CodeEditor } from '#ui/field/index';
import { MetaLine } from '#ui/screens/agents/agent/parts';
import type { InstructionsEdit, StandingAgent } from '#ui/screens/agents/types';
import { diffLines } from '#ui/screens/config-edit/index';

export type InstructionsEditorProps = {
  agent: StandingAgent;
  edit: InstructionsEdit;
  onDraftChange: (text: string) => void;
};

/** The agent's instructions file open for editing, with the added lines marked. */
export const InstructionsEditor = ({ agent, edit, onDraftChange }: InstructionsEditorProps) => {
  const changed = diffLines(agent.instructions, edit.draft, 0)
    .lines.filter((line) => line.kind === 'add')
    .map((line) => line.number);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto ps-6 pe-6 pt-3 pb-10">
      <MetaLine
        parts={[
          { text: agent.file, strong: true },
          { text: ' · in the EDGAR repository, beside edgar.toml' },
        ]}
      />
      <CodeEditor
        label={`${agent.name} instructions`}
        language="markdown"
        value={edit.draft}
        changedLines={changed}
        problem={edit.problem}
        readOnly={edit.state === 'saving'}
        className="bg-panel py-3"
        onValueChange={onDraftChange}
      />
      <p className="m-0 text-meta text-muted">{`Markdown · line ${edit.draft.split('\n').length} · admins only`}</p>
    </div>
  );
};
