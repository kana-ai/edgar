import type { SettingsDialog, SettingsScreenProps } from '#ui/screens/settings/settings-props';
import type { SettingsData } from '#ui/screens/settings/types';
import { AddKeyDialog, RemoveKeyDialog } from './key-dialogs';
import { InviteDialog, PauseDialog, RemoveDialog } from './settings-dialogs';

/** The one open dialog, found from its kind in the loaded settings. */
export const SettingsDialogs = ({
  props,
  data,
  dialog,
  close,
}: {
  props: SettingsScreenProps;
  data: SettingsData;
  dialog: SettingsDialog | undefined;
  close: (open: boolean) => void;
}) => {
  const member =
    dialog?.kind === 'remove' ? data.members.find((m) => m.id === dialog.memberId) : undefined;
  const modelKey =
    dialog?.kind === 'removeKey' ? data.keys?.find((k) => k.id === dialog.keyId) : undefined;
  return (
    <>
      <InviteDialog
        open={dialog?.kind === 'invite'}
        onOpenChange={close}
        onInvite={props.onInvite}
      />
      {member === undefined ? null : (
        <RemoveDialog open onOpenChange={close} member={member} onRemove={props.onRemove} />
      )}
      {modelKey === undefined ? null : (
        <RemoveKeyDialog
          open
          onOpenChange={close}
          modelKey={modelKey}
          onRemove={props.onRemoveKey}
        />
      )}
      {dialog?.kind === 'addKey' ? (
        <AddKeyDialog
          open
          onOpenChange={close}
          onAdd={props.onAddKey}
          lendSubscriptions={data.lendSubscriptions === true}
        />
      ) : null}
      <PauseDialog
        open={dialog?.kind === 'pause'}
        onOpenChange={close}
        running={data.pause.running}
        onPause={props.onPause}
      />
    </>
  );
};
