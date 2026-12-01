import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Icon, MoreHorizontalIcon } from '#ui/icon/index';
import type { ScreenAction, ScreenContext } from '#ui/screens/document/types';
import { Menu } from '#ui/surfaces/index';
import { ActionDialog, iconOf } from './button';
import { startAction } from './run';

const isDanger = (action: ScreenAction) =>
  action.kind === 'call' && (action.tone === 'danger' || action.confirm?.danger === true);

/**
 * The More button: a menu of actions that do not fit as buttons. A pick runs the action, or opens its confirmation or form, which stays open after the menu closes.
 * @param props The actions, the page's context and classes for the button.
 * @returns The button, its menu and the dialog of the action picked.
 */
export const ActionMenu = ({
  actions,
  context,
  className,
}: {
  actions: readonly ScreenAction[];
  context: ScreenContext;
  className?: string | undefined;
}) => {
  const [opened, setOpened] = useState<ScreenAction | undefined>(undefined);
  const [dialog, setDialog] = useState(false);
  return (
    <>
      <Menu.Root>
        <Menu.Trigger
          className={className}
          render={
            <Button
              variant="quiet"
              iconOnly={{ label: 'More actions' }}
              startIcon={<Icon icon={MoreHorizontalIcon} size={16} className="text-muted" />}
            />
          }
        />
        <Menu.Popup align="end" className="w-56">
          {actions.map((action) => (
            <Menu.Item
              key={action.label}
              title={action.label}
              lead={iconOf(action.icon)}
              className={isDanger(action) ? '[&_span]:text-bad' : undefined}
              onClick={() => {
                setOpened(action);
                startAction(action, context, {
                  open: () => {
                    setDialog(true);
                  },
                  setBusy: () => undefined,
                });
              }}
            />
          ))}
        </Menu.Popup>
      </Menu.Root>
      {opened === undefined ? null : (
        <ActionDialog action={opened} context={context} open={dialog} onOpenChange={setDialog} />
      )}
    </>
  );
};
