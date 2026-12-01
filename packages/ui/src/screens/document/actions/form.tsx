import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Notice } from '#ui/feedback/index';
import { Field, Select, Switch, TextArea } from '#ui/field/index';
import type { ScreenContext, ScreenField, ScreenForm } from '#ui/screens/document/types';
import { Dialog } from '#ui/surfaces/index';

type Values = Readonly<Record<string, string | boolean>>;

const initialOf = (form: ScreenForm): Values =>
  Object.fromEntries(form.fields.map((field) => [field.name, field.value]));

const LABEL = 'm-0 text-meta font-medium text-ink';

/**
 * One field of a form: a select whose disabled options say why, a text area, or a switch.
 * @param props The field, its value now and what a change does.
 * @returns The field.
 */
const FormField = ({
  field,
  value,
  onChange,
}: {
  field: ScreenField;
  value: string | boolean | undefined;
  onChange: (value: string | boolean) => void;
}) => {
  switch (field.kind) {
    case 'select':
      return (
        <div className="flex flex-col gap-1.5">
          <p className={LABEL}>{field.label}</p>
          <Select
            label={field.label}
            className="w-full"
            value={typeof value === 'string' ? value : field.value}
            options={field.options.map((option) => ({
              value: option.value,
              label: option.label,
              description: option.disabled ?? option.detail,
              disabled: option.disabled !== undefined,
            }))}
            onValueChange={onChange}
          />
        </div>
      );
    case 'text':
      return (
        <Field.Root>
          <Field.Label>{field.label}</Field.Label>
          <TextArea
            rows={3}
            value={typeof value === 'string' ? value : field.value}
            placeholder={field.placeholder}
            onValueChange={onChange}
          />
          {field.hint === undefined ? null : <Field.Description>{field.hint}</Field.Description>}
        </Field.Root>
      );
    case 'switch':
      return (
        <label className="flex flex-col gap-1">
          <span className="flex items-center gap-2.5 text-body text-ink">
            <Switch
              checked={typeof value === 'boolean' ? value : field.value}
              onCheckedChange={(on: boolean) => {
                onChange(on);
              }}
            />
            {field.label}
          </span>
          {field.hint === undefined ? null : (
            <span className="text-meta text-muted">{field.hint}</span>
          )}
        </label>
      );
    default:
      field satisfies never;
      throw new Error('unreachable');
  }
};

export type FormDialogProps = {
  form: ScreenForm;
  context: ScreenContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * A form in a dialog: its fields, its notice, then Cancel and its submit button, which posts the fields' values on top of the fixed input. A refusal keeps the dialog open and shows why.
 * @param props The form, the page's context and whether the dialog is open.
 * @returns The dialog.
 */
export const FormDialog = ({ form, context, open, onOpenChange }: FormDialogProps) => {
  const [values, setValues] = useState(() => initialOf(form));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const close = () => {
    setValues(initialOf(form));
    setFailure(undefined);
    onOpenChange(false);
  };
  const submit = () => {
    setBusy(true);
    setFailure(undefined);
    context.onCall(form.path, { ...form.input, ...values }).then(
      (outcome) => {
        setBusy(false);
        if (outcome.ok) close();
        else setFailure(outcome.message);
      },
      (bug: unknown) => {
        setBusy(false);
        reportError(bug);
      },
    );
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <Dialog.Popup className="w-115">
        <Dialog.Title>{form.title}</Dialog.Title>
        <Dialog.Body>
          {form.fields.map((field) => (
            <FormField
              key={field.name}
              field={field}
              value={values[field.name]}
              onChange={(value) => {
                setValues({ ...values, [field.name]: value });
              }}
            />
          ))}
          {form.notice === undefined ? null : (
            <p className="m-0 text-meta text-muted">{form.notice}</p>
          )}
          {failure === undefined ? null : <Notice tone="bad">{failure}</Notice>}
        </Dialog.Body>
        <Dialog.Footer className="justify-end">
          <Dialog.Close disabled={busy} render={<Button variant="secondary" />}>
            Cancel
          </Dialog.Close>
          <Button variant="primary" busy={busy} onClick={submit}>
            {form.submit}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
};
