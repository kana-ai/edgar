import { useState } from 'react';
import { Field, Input, Select, type SelectOption } from '#ui/field/index';
import { keyName, PROVIDER_NAMES } from '#ui/screens/settings/settings-logic';
import type { KeyKind, KeyProvider, ModelKey, NewModelKey } from '#ui/screens/settings/types';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

type Open = { open: boolean; onOpenChange: (open: boolean) => void };

const PROVIDERS = [
  { value: 'anthropic', label: PROVIDER_NAMES.anthropic },
  { value: 'openai', label: PROVIDER_NAMES.openai },
] as const satisfies readonly { value: KeyProvider; label: string }[];

const kindsFor = (provider: KeyProvider): readonly SelectOption[] => [
  { value: 'api_key', label: 'API key', description: 'From the provider console' },
  {
    value: 'subscription',
    label: 'Subscription',
    description: 'A token from claude setup-token',
    disabled: provider === 'openai',
  },
];

const isProvider = (value: string): value is KeyProvider =>
  PROVIDERS.some((choice) => choice.value === value);

const isKind = (value: string): value is KeyKind => value === 'api_key' || value === 'subscription';

export type AddKeyDialogProps = Open & {
  onAdd: (key: NewModelKey) => Outcome;
};

/** A provider, a kind and the key itself; a subscription serves every run of the workspace, its owner's first, an API key pays only for runs its owner starts, and the value is dropped after each try. */
export const AddKeyDialog = ({ open, onOpenChange, onAdd }: AddKeyDialogProps) => {
  const [provider, setProvider] = useState<KeyProvider>('anthropic');
  const [kind, setKind] = useState<KeyKind>('api_key');
  const [value, setValue] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      className="w-110"
      title="Add a model key"
      description="EDGAR checks the key with one small model call before it keeps it. You never see it again."
      confirmLabel="Check and add"
      onConfirm={() => {
        const typed = value.trim();
        setValue('');
        return typed === ''
          ? { ok: false, message: 'Paste the key first.' }
          : onAdd({ provider, kind, value: typed });
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-meta font-medium text-ink">Provider</p>
          <Select
            label="Provider"
            className="w-full"
            value={provider}
            options={PROVIDERS}
            onValueChange={(next) => {
              if (!isProvider(next)) return;
              setProvider(next);
              if (next === 'openai') setKind('api_key');
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-meta font-medium text-ink">Kind</p>
          <Select
            label="Kind"
            className="w-full"
            value={kind}
            options={kindsFor(provider)}
            note={provider === 'openai' ? 'OpenAI takes API keys only.' : undefined}
            onValueChange={(next) => {
              if (isKind(next)) setKind(next);
            }}
          />
        </div>
      </div>
      <Field.Root>
        <Field.Label>Key</Field.Label>
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="h-9 font-mono"
          value={value}
          onValueChange={(next: string) => {
            setValue(next);
          }}
        />
      </Field.Root>
      <p className="m-0 text-meta text-muted">
        {kind === 'subscription'
          ? 'The subscription serves every run of the workspace, yours first.'
          : 'The key pays only for runs you start.'}
      </p>
    </ConfirmationDialog>
  );
};

export type RemoveKeyDialogProps = Open & {
  modelKey: ModelKey;
  onRemove: (keyId: string) => Outcome;
};

/** Runs stop using the key at once; revoking it at the provider stays with its owner. */
export const RemoveKeyDialog = ({
  open,
  onOpenChange,
  modelKey,
  onRemove,
}: RemoveKeyDialogProps) => (
  <ConfirmationDialog
    open={open}
    onOpenChange={onOpenChange}
    title={`Remove the ${keyName(modelKey)}?`}
    description={`Your runs stop using it at once. Revoke it in the ${PROVIDER_NAMES[modelKey.provider]} console too; EDGAR can’t do that for you.`}
    confirmLabel="Remove key"
    tone="danger"
    onConfirm={() => onRemove(modelKey.id)}
  />
);
