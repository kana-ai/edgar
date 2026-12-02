import { useState } from 'react';
import { Field, Input, Select } from '#ui/field/index';
import { kindsFor } from '#ui/screens/settings/settings-logic';
import type { KeyKind, KeyProvider, ModelKey, NewModelKey } from '#ui/screens/settings/types';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

type Open = { open: boolean; onOpenChange: (open: boolean) => void };

const isKind = (value: string): value is KeyKind => value === 'api_key' || value === 'subscription';

export type AddKeyDialogProps = Open & {
  providers: readonly KeyProvider[];
  onAdd: (key: NewModelKey) => Outcome;
};

/** A provider, a kind and the key itself; a subscription serves every run of the workspace, its owner's first, an API key pays only for runs its owner starts, and the value is dropped after each try. */
export const AddKeyDialog = ({ open, onOpenChange, providers, onAdd }: AddKeyDialogProps) => {
  const [providerId, setProviderId] = useState(providers[0]?.id ?? '');
  const provider = providers.find((choice) => choice.id === providerId);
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
        if (provider === undefined) return { ok: false, message: 'Pick a provider first.' };
        return typed === ''
          ? { ok: false, message: 'Paste the key first.' }
          : onAdd({ provider: provider.id, kind, value: typed });
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-meta font-medium text-ink">Provider</p>
          <Select
            label="Provider"
            className="w-full"
            value={providerId}
            options={providers.map((choice) => ({ value: choice.id, label: choice.name }))}
            onValueChange={(next) => {
              const chosen = providers.find((choice) => choice.id === next);
              if (chosen === undefined) return;
              setProviderId(chosen.id);
              if (chosen.subscription !== 'token') setKind('api_key');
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
            note={
              provider?.subscription === 'login'
                ? `Add a ${provider.labels.subscription} with edgar credentials add.`
                : undefined
            }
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
    title={`Remove the ${modelKey.label}?`}
    description={`Your runs stop using it at once. Revoke it in the ${modelKey.providerName} console too; EDGAR can’t do that for you.`}
    confirmLabel="Remove key"
    tone="danger"
    onConfirm={() => onRemove(modelKey.id)}
  />
);
