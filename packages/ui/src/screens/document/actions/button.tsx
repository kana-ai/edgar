import { useState } from 'react';
import { Button, type ButtonVariant } from '#ui/button/index';
import { toast } from '#ui/feedback/index';
import * as icons from '#ui/icon/index';
import { followLink, resolveHref } from '#ui/screens/document/links';
import type { ScreenAction, ScreenContext } from '#ui/screens/document/types';
import { ConfirmationDialog } from '#ui/surfaces/index';
import { FormDialog } from './form';
import { startAction } from './run';

const isIcon = (value: unknown): value is icons.IconSvgElement => Array.isArray(value);

/** The kit's Hugeicons by name, so a document can name one. */
const ICONS: ReadonlyMap<string, icons.IconSvgElement> = new Map(
  Object.entries(icons).flatMap(([name, value]): (readonly [string, icons.IconSvgElement])[] =>
    isIcon(value) ? [[name, value]] : [],
  ),
);

/**
 * Finds the icon a document names.
 * @param name A Hugeicons name, such as `Copy01Icon`.
 * @returns The icon, or nothing when the kit does not carry that one.
 */
export const iconOf = (name: string | undefined): icons.IconSvgElement | undefined =>
  name === undefined ? undefined : ICONS.get(name);

/**
 * The button look of an action: its tone when it has one, quiet when not.
 * @param action The action.
 * @returns The button variant.
 */
const variantOf = (action: ScreenAction): ButtonVariant => {
  const tone = action.kind === 'call' || action.kind === 'form' ? action.tone : undefined;
  if (tone === 'primary') return 'primary';
  if (tone === 'danger') return 'danger';
  return tone === 'plain' ? 'secondary' : 'quiet';
};

export type ActionDialogProps = {
  action: ScreenAction;
  context: ScreenContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * The dialog an action opens before it runs: a call's confirmation, red when it is dangerous, or a form; nothing for the other kinds.
 * @param props The action, the page's context and whether the dialog is open.
 * @returns The dialog, or nothing.
 */
export const ActionDialog = ({ action, context, open, onOpenChange }: ActionDialogProps) => {
  if (action.kind === 'form') {
    return (
      <FormDialog form={action.form} context={context} open={open} onOpenChange={onOpenChange} />
    );
  }
  if (action.kind !== 'call' || action.confirm === undefined) return null;
  const { confirm, done } = action;
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title={confirm.title}
      description={confirm.text}
      confirmLabel={confirm.confirm}
      tone={confirm.danger ? 'danger' : 'primary'}
      onConfirm={() =>
        context.onCall(action.path, action.input).then((outcome) => {
          if (outcome.ok && done !== undefined) toast({ kind: 'done', title: done });
          return outcome;
        })
      }
    />
  );
};

/**
 * A document's button: a link drawn as a button, or a button that copies, downloads, calls a route with the house busy state, or opens its confirmation or form.
 * @param props The action, the page's context and an optional look in place of the action's own.
 * @returns The button and its dialog.
 */
export const ActionButton = ({
  action,
  context,
  variant,
}: {
  action: ScreenAction;
  context: ScreenContext;
  variant?: ButtonVariant | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const icon = iconOf(action.icon);
  const look = {
    variant: variant ?? variantOf(action),
    busy,
    startIcon: icon === undefined ? undefined : <icons.Icon icon={icon} size={14} />,
  };
  if (action.kind === 'link') {
    const { href } = action;
    return (
      <Button
        {...look}
        nativeButton={false}
        render={
          <a
            href={resolveHref(href, context.query)}
            {...(href.startsWith('https://') ? { target: '_blank', rel: 'noreferrer' } : {})}
            onClick={(event) => {
              followLink(event, href, context);
            }}
          />
        }
      >
        {action.label}
      </Button>
    );
  }
  return (
    <>
      <Button
        {...look}
        onClick={() => {
          startAction(action, context, {
            open: () => {
              setOpen(true);
            },
            setBusy,
          });
        }}
      >
        {action.label}
      </Button>
      <ActionDialog action={action} context={context} open={open} onOpenChange={setOpen} />
    </>
  );
};

/**
 * A row of buttons, as a markdown block, a rail section or a state ends with.
 * @param props The actions and the page's context.
 * @returns The row, or nothing when there are no actions.
 */
export const ActionRow = ({
  actions,
  context,
}: {
  actions: readonly ScreenAction[] | undefined;
  context: ScreenContext;
}) =>
  actions === undefined || actions.length === 0 ? null : (
    <div className="flex flex-wrap items-center gap-1">
      {actions.map((action) => (
        <ActionButton key={action.label} action={action} context={context} />
      ))}
    </div>
  );
