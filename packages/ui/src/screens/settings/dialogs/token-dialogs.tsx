import { useRef, useState } from 'react';
import { Field, Input, RadioList } from '#ui/field/index';
import { CommandWell } from '#ui/screens/config-edit/index';
import type { AccessToken, MadeToken, NewToken, TokenAccess } from '#ui/screens/settings/types';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

type Open = { open: boolean; onOpenChange: (open: boolean) => void };

const ACCESS_CHOICES = [
  { value: 'read', label: 'Read', description: 'Reads runs, timelines, checks and memory' },
  {
    value: 'write',
    label: 'Write',
    description: 'Also retries and stops runs, as your role allows; never answers',
  },
] as const satisfies readonly { value: TokenAccess; label: string; description: string }[];

const isAccess = (value: string): value is TokenAccess =>
  ACCESS_CHOICES.some((choice) => choice.value === value);

/**
 * Builds the line that adds EDGAR to Claude Code with a token.
 * @param address The address of /mcp, or null when the deployment sets none.
 * @param token The token's text.
 * @returns The command.
 */
const claudeCommandOf = (address: string | null, token: string): string =>
  `claude mcp add --transport http edgar ${address ?? '<EDGAR address>/mcp'} --header "Authorization: Bearer ${token}"`;

export type MakeTokenDialogProps = Open & {
  address: string | null;
  onMake: (token: NewToken) => Promise<MadeToken>;
  onCopy: (text: string) => void;
};

/** A name and Read or Write, then the token shown once with the command that connects Claude Code; the token lives only in this dialog and is gone once it closes. */
export const MakeTokenDialog = ({
  open,
  onOpenChange,
  address,
  onMake,
  onCopy,
}: MakeTokenDialogProps) => {
  const [name, setName] = useState('');
  const [access, setAccess] = useState<TokenAccess>('read');
  const [token, setToken] = useState<string | undefined>(undefined);
  /** Keeps the dialog open when the form's confirm closes it after the token arrived. */
  const made = useRef(false);
  if (token !== undefined) {
    return (
      <ConfirmationDialog
        open={open}
        onOpenChange={onOpenChange}
        className="w-140"
        title="Copy your token now"
        description="EDGAR keeps only its hash, so you won’t see it again. Run the command in a terminal to connect Claude Code."
        confirmLabel="Done"
        cancelLabel="Close"
        onConfirm={() => ({ ok: true })}
      >
        <CommandWell heading="Token" lines={[{ text: token }]} onCopy={onCopy} />
        <CommandWell
          heading="Connect Claude Code"
          lines={[{ text: claudeCommandOf(address, token) }]}
          onCopy={onCopy}
        />
        {address === null ? (
          <p className="m-0 text-meta text-muted">
            Put the address people use to reach EDGAR in place of {'<EDGAR address>'}.
          </p>
        ) : null}
      </ConfirmationDialog>
    );
  }
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && made.current) return;
        onOpenChange(next);
      }}
      className="w-110"
      title="Make a token"
      description="The token lets your own Claude Code call EDGAR’s tools on /mcp as you."
      confirmLabel="Make token"
      onConfirm={() => {
        const typed = name.trim();
        if (typed === '') return { ok: false, message: 'Give the token a name, like laptop.' };
        return onMake({ name: typed, access }).then((result) => {
          if (!result.ok) return { ok: false, message: result.message };
          made.current = true;
          setToken(result.token);
          return { ok: true };
        });
      }}
    >
      <Field.Root>
        <Field.Label>Name</Field.Label>
        <Input
          className="h-9"
          maxLength={60}
          value={name}
          placeholder="laptop"
          onValueChange={(next: string) => {
            setName(next);
          }}
        />
      </Field.Root>
      <div>
        <p className="m-0 mb-1.5 text-meta font-medium text-ink">Access</p>
        <RadioList
          label="Access"
          value={access}
          choices={ACCESS_CHOICES}
          onValueChange={(next) => {
            if (isAccess(next)) setAccess(next);
          }}
        />
      </div>
    </ConfirmationDialog>
  );
};

export type RevokeTokenDialogProps = Open & {
  token: AccessToken;
  onRevoke: (tokenId: string) => Outcome;
};

/** EDGAR refuses the token at once, and a revoked token never works again. */
export const RevokeTokenDialog = ({
  open,
  onOpenChange,
  token,
  onRevoke,
}: RevokeTokenDialogProps) => (
  <ConfirmationDialog
    open={open}
    onOpenChange={onOpenChange}
    title={`Revoke ${token.name}?`}
    description="Every tool connected with it is refused at once. A revoked token never works again; make a new one instead."
    confirmLabel="Revoke token"
    tone="danger"
    onConfirm={() => onRevoke(token.id)}
  />
);
