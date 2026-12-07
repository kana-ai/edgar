import type { SettingsDialog, SettingsScreenProps } from '#ui/screens/settings/settings-props';
import type { SettingsData } from '#ui/screens/settings/types';
import { AuditSection } from './audit/audit-section';
import { BudgetsSection } from './budgets-section';
import { ConnectionsSection } from './connections-section';
import { FilesSection } from './files-section';
import { GeneralSection } from './general-section';
import { KeysSection } from './keys-section';
import { MembersSection } from './members/members-section';
import { ModelAccessSection } from './model-access-section';
import { NotificationsSection } from './notifications-section';
import { PauseSection } from './pause-section';
import { PreferencesSection } from './preferences-section';
import { ProfileSection } from './profile-section';
import { RemindersSection } from './reminders-section';
import { SignInSection } from './signin-section';
import type { Editing } from './settings-rows';

/** The open settings page, with the editing state every row reads. */
export const SettingsPageView = ({
  props,
  data,
  narrow,
  setDialog,
}: {
  props: SettingsScreenProps;
  data: SettingsData;
  narrow: boolean;
  setDialog: (dialog: SettingsDialog) => void;
}) => {
  const editing: Editing = {
    readOnly: props.readOnly === true,
    admin: data.members.find((member) => member.role === 'admin')?.name ?? 'an Admin',
    change: props.change,
    justChanged: data.justChanged,
    onEdit: props.onEdit,
  };
  switch (props.page) {
    case 'profile':
      return (
        <ProfileSection
          profile={data.profile}
          editing={editing}
          onName={props.onName}
          onLeave={() => {
            setDialog({ kind: 'leave' });
          }}
        />
      );
    case 'preferences':
      return (
        <PreferencesSection
          data={props.preferences}
          editing={editing}
          onTheme={props.onTheme}
          onTimeZone={props.onTimeZone}
          onStartPage={props.onStartPage}
        />
      );
    case 'notifications': {
      const { onNotify, onReviewLevel, onChatLink, onChatUnlink, onEmailTest } = props;
      if (
        onNotify === undefined ||
        onReviewLevel === undefined ||
        onChatLink === undefined ||
        onChatUnlink === undefined ||
        onEmailTest === undefined
      ) {
        throw new Error('Notifications is listed without its actions');
      }
      return (
        <NotificationsSection
          data={data.notifications}
          editing={editing}
          onNotify={onNotify}
          onReviewLevel={onReviewLevel}
          onChatLink={onChatLink}
          onChatUnlink={onChatUnlink}
          onEmailTest={onEmailTest}
          onRetry={props.onRetry}
        />
      );
    }
    case 'general':
      return (
        <GeneralSection
          data={data.general}
          editing={editing}
          onOpenFiles={() => {
            props.onPage('files');
          }}
        />
      );
    case 'members':
      return (
        <MembersSection
          members={data.members}
          invites={data.invites}
          editing={editing}
          workspace={data.profile.workspace}
          narrow={narrow}
          onRoleChange={props.onRoleChange}
          onInvite={() => {
            setDialog({ kind: 'invite' });
          }}
          onRemove={(memberId) => {
            setDialog({ kind: 'remove', memberId });
          }}
          onCancelInvite={props.onCancelInvite}
        />
      );
    case 'models':
      return (
        <ModelAccessSection
          keys={data.workspaceKeys}
          editing={editing}
          onTest={props.onTestWorkspaceKey}
          onRetry={props.onRetry}
        />
      );
    case 'budgets':
      return <BudgetsSection data={data.budgets} editing={editing} />;
    case 'keys':
      return (
        <KeysSection
          keys={data.keys}
          editing={editing}
          onTest={props.onTestKey}
          onRemove={(keyId) => {
            setDialog({ kind: 'removeKey', keyId });
          }}
          onAdd={() => {
            setDialog({ kind: 'addKey' });
          }}
          onRetry={props.onRetry}
        />
      );
    case 'connections':
      if (props.onMakeToken === undefined || props.onRevokeToken === undefined) {
        throw new Error('Connections is listed without its actions');
      }
      return (
        <ConnectionsSection
          data={data.connections}
          editing={editing}
          onMake={() => {
            setDialog({ kind: 'makeToken' });
          }}
          onRevoke={(tokenId) => {
            setDialog({ kind: 'revokeToken', tokenId });
          }}
          onRetry={props.onRetry}
          onCopy={props.onCopy}
        />
      );
    case 'reminders':
      return <RemindersSection data={data.reminders} editing={editing} />;
    case 'pause':
      return (
        <PauseSection
          data={data.pause}
          editing={editing}
          onPause={props.onPause}
          onResume={props.onResume}
        />
      );
    case 'signin':
      return <SignInSection data={data.signIn} editing={editing} />;
    case 'files':
      return <FilesSection files={data.files} editing={editing} />;
    case 'audit': {
      const { onAudit } = props;
      if (onAudit === undefined) throw new Error('Audit log is listed without its action');
      return (
        <AuditSection
          data={data.audit}
          editing={editing}
          narrow={narrow}
          onQuery={onAudit}
          onRetry={props.onRetry}
        />
      );
    }
    default:
      props.page satisfies never;
      throw new Error('unreachable');
  }
};
