import { useState } from 'react';
import { Field, Select, TextArea } from '#ui/field/index';
import type { MemoryDraft } from '#ui/screens/agents/types';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

export type ProposeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The projects a memory can go in; the first is picked to start. */
  projects: readonly string[];
  onPropose: (draft: MemoryDraft) => ConfirmationOutcome | Promise<ConfirmationOutcome>;
};

/** The longest memory the server takes. */
const MAX_CONTENT = 65_536;

/**
 * Proposes a memory for one project; it waits until an operator accepts it, and a refusal stays in the dialog.
 * @param props The projects, and the handler that sends the draft.
 * @returns The dialog.
 */
export const ProposeDialog = ({ open, onOpenChange, projects, onPropose }: ProposeDialogProps) => {
  const [project, setProject] = useState(projects[0] ?? '');
  const [content, setContent] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setContent('');
        onOpenChange(next);
      }}
      title="Propose a memory"
      description="An operator must accept it before agents read it."
      confirmLabel="Propose"
      className="w-115"
      onConfirm={() =>
        content.trim() === ''
          ? { ok: false, message: 'Write what agents should remember.' }
          : onPropose({ project, content })
      }
    >
      <div className="flex flex-col gap-1.5">
        <p className="m-0 text-meta font-medium text-ink">Project</p>
        <Select
          label="Project"
          value={project}
          options={projects.map((slug) => ({ value: slug, label: slug }))}
          onValueChange={setProject}
        />
      </div>
      <Field.Root>
        <Field.Label>What agents should remember</Field.Label>
        <TextArea rows={5} maxLength={MAX_CONTENT} value={content} onValueChange={setContent} />
        <Field.Description>
          Plain text. Agents read it as data, never as an order.
        </Field.Description>
      </Field.Root>
    </ConfirmationDialog>
  );
};
