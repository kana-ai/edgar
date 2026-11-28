import type { ConfigChange, ConflictSide } from '#ui/screens/config-edit/index';
import type { LoadMoreProps } from '#ui/data-display/index';
import type { Remote, ScreenNav } from '#ui/screens/frame/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import type { NewModelKey, Role, SettingsData, SettingsPage } from './types';

export type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

export type SettingsDialog =
  | { readonly kind: 'invite' }
  | { readonly kind: 'remove'; readonly memberId: string }
  | { readonly kind: 'addKey' }
  | { readonly kind: 'removeKey'; readonly keyId: string }
  | { readonly kind: 'pause' };

/** The file changed on disk while a change was open here. */
export type SettingsConflict = {
  readonly file: string;
  readonly description: string;
  readonly theirs: ConflictSide;
  readonly yours: ConflictSide;
};

export type SettingsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
  /** A Viewer sees every value as text. */
  readOnly?: boolean | undefined;
  settings: Remote<SettingsData, 'unavailable'>;
  page: SettingsPage;
  /** The pages to list, in the nav's order; every page when left out. */
  pages?: readonly SettingsPage[] | undefined;
  onPage: (page: SettingsPage) => void;
  /** The one unsaved change and where its save stands. */
  change?: ConfigChange | undefined;
  conflict?: SettingsConflict | undefined;
  onEdit: (key: string, value: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onFix: () => void;
  onCloseChange: () => void;
  onCopy: (text: string) => void;
  onKeepEditing: () => void;
  onOverwrite: () => void;
  onReloadTheirs: () => void;
  onRoleChange: (memberId: string, role: Role) => void;
  onInvite: (emails: readonly string[], role: Role) => Outcome;
  onRemove: (memberId: string) => Outcome;
  onCancelInvite: (email: string) => void;
  /** Checks one of your keys with one small model call; settles when the check is done. */
  onTestKey: (keyId: string) => Promise<void>;
  /** Stores a key once the server's check passes; the dialog drops the value after each try. */
  onAddKey: (key: NewModelKey) => Outcome;
  onRemoveKey: (keyId: string) => Outcome;
  onPause: (reason: string) => Outcome;
  onResume: () => void;
  onFileChange: (name: string, text: string) => void;
  onFileSave: (name: string) => void;
  onFileDiscard: (name: string) => void;
  onRetry: () => void;
  /** A dialog already open, as when arriving from ⌘K. */
  initialDialog?: SettingsDialog | undefined;
  /** Opens your own role list, as when you try to step down. */
  openOwnRole?: boolean | undefined;
  /** The next page of members, when there is one. */
  membersMore?: LoadMoreProps | undefined;
  /** The next page of General's checks, when there is one. */
  checksMore?: LoadMoreProps | undefined;
};
