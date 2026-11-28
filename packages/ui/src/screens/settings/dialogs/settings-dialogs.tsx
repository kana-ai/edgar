import { useState } from 'react';
import { Field, Input, RadioList } from '#ui/field/index';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';
import { emailsIn } from '#ui/screens/settings/settings-logic';
import type { Member, Role } from '#ui/screens/settings/types';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

type Open = { open: boolean; onOpenChange: (open: boolean) => void };

const ROLE_CHOICES = [
  { value: 'viewer', label: 'Viewer', description: 'Sees every run, cost and setting' },
  {
    value: 'operator',
    label: 'Operator',
    description: 'Also answers, approves, stops and retries',
  },
  {
    value: 'admin',
    label: 'Admin',
    description: 'Also changes settings, members and integrations',
  },
] as const satisfies readonly { value: Role; label: string; description: string }[];

const isRole = (value: string): value is Role => ROLE_CHOICES.some((c) => c.value === value);

export type InviteDialogProps = Open & {
  onInvite: (emails: readonly string[], role: Role) => Outcome;
};

/** Several addresses at once, one role, and what happens next. */
export const InviteDialog = ({ open, onOpenChange, onInvite }: InviteDialogProps) => {
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('operator');
  const emails = emailsIn(text);
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      className="w-110"
      title="Invite people"
      description="Each address gets a grant in edgar.toml. They can sign in once edgard restarts."
      confirmLabel={
        emails.length === 0
          ? 'Send invites'
          : `Send ${emails.length} invite${emails.length === 1 ? '' : 's'}`
      }
      onConfirm={() =>
        emails.length === 0
          ? { ok: false, message: 'Add at least one email address, like priya@acme.dev.' }
          : onInvite(emails, role)
      }
    >
      <Field.Root>
        <Field.Label>Email addresses</Field.Label>
        <Input
          className="h-9"
          value={text}
          placeholder="name@acme.dev, another@acme.dev"
          onValueChange={(value: string) => {
            setText(value);
          }}
        />
      </Field.Root>
      <div>
        <p className="m-0 mb-1.5 text-meta font-medium text-ink">Role</p>
        <RadioList
          label="Role"
          value={role}
          choices={ROLE_CHOICES}
          onValueChange={(next) => {
            if (isRole(next)) setRole(next);
          }}
        />
      </div>
    </ConfirmationDialog>
  );
};

export type RemoveDialogProps = Open & {
  member: Member;
  onRemove: (memberId: string) => Outcome;
};

/** What they lose, what stays, and where their questions go. */
export const RemoveDialog = ({ open, onOpenChange, member, onRemove }: RemoveDialogProps) => {
  const first = member.name.split(' ')[0] ?? member.name;
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Remove ${member.name}?`}
      description={
        member.removal?.what ?? `${first} loses access at once and is signed out everywhere.`
      }
      confirmLabel={`Remove ${first}`}
      tone="danger"
      onConfirm={() => onRemove(member.id)}
    >
      {member.removal === undefined ? null : (
        <p className="m-0 text-muted">{member.removal.after}</p>
      )}
    </ConfirmationDialog>
  );
};

export type PauseDialogProps = Open & {
  running: number;
  onPause: (reason: string) => Outcome;
};

/** What waits, what carries on, what everyone sees; the reason is optional. */
export const PauseDialog = ({ open, onOpenChange, running, onPause }: PauseDialogProps) => {
  const [reason, setReason] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Pause new work?"
      description={`New tickets from Linear, GitHub and the feeders wait in the queue; nothing is dropped. The ${running} running runs carry on. Everyone sees one line on Home with Resume.`}
      confirmLabel="Pause new work"
      onConfirm={() => onPause(reason.trim())}
    >
      <Field.Root>
        <Field.Label>Why (optional)</Field.Label>
        <Input
          className="h-9"
          value={reason}
          onValueChange={(value: string) => {
            setReason(value);
          }}
        />
      </Field.Root>
    </ConfirmationDialog>
  );
};
