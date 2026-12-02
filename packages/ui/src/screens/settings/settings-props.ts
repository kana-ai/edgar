import type { ConfigChange, ConflictSide } from '#ui/screens/config-edit/index';
import type { Theme } from '#ui/navigation/index';
import type { Remote, ScreenNav } from '#ui/screens/frame/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import type {
  AuditQuery,
  MadeToken,
  NewModelKey,
  NewToken,
  NotifyChannel,
  NotifyEvent,
  ReviewLevel,
  PreferencesData,
  Role,
  SettingsData,
  SettingsPage,
} from './types';

export type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

export type SettingsDialog =
  | { readonly kind: 'invite' }
  | { readonly kind: 'remove'; readonly memberId: string }
  | { readonly kind: 'addKey' }
  | { readonly kind: 'removeKey'; readonly keyId: string }
  | { readonly kind: 'makeToken' }
  | { readonly kind: 'revokeToken'; readonly tokenId: string }
  | { readonly kind: 'leave' };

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
  /** A workspace page this person asked for but only an Admin opens, and the Admin to ask: "Ada Park", or "an Admin". */
  denied?: { readonly page: SettingsPage; readonly admin: string } | undefined;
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
  /** Checks one of the workspace's keys, named by its variable, with one small model call; settles when the check is done. */
  onTestWorkspaceKey: (variable: string) => Promise<void>;
  /** Pauses new work with the typed reason; settles when the request is done. */
  onPause: (reason: string) => Promise<void>;
  /** Resumes new work; settles when the request is done. */
  onResume: () => Promise<void>;
  onRetry: () => void;
  /** Saves the name you give yourself; a refusal shows under the field. */
  onName: (name: string) => Outcome;
  /** Takes you out of the workspace once you confirm. */
  onLeave: () => Outcome;
  /** Your display choices, shown on Preferences. */
  preferences: PreferencesData;
  /** Sets the appearance the account menu sets too. */
  onTheme: (theme: Theme) => void;
  onTimeZone: (zone: string) => void;
  onStartPage: (page: string) => void;
  /** Turns one event on or off in one place; Notifications' actions are left out where the page is not listed. */
  onNotify?: ((event: NotifyEvent, channel: NotifyChannel, on: boolean) => void) | undefined;
  /** Picks your review level for pull requests you write. */
  onReviewLevel?: ((level: ReviewLevel) => void) | undefined;
  /** Starts linking your chat account. */
  onChatLink?: (() => void) | undefined;
  onChatUnlink?: (() => void) | undefined;
  /** Sends a test email to your address; settles when it is sent. */
  onEmailTest?: (() => Promise<void>) | undefined;
  /** Makes a personal access token and answers its text once; left out where Connections is not listed. */
  onMakeToken?: ((token: NewToken) => Promise<MadeToken>) | undefined;
  /** Revokes one of your tokens at once; left out where Connections is not listed. */
  onRevokeToken?: ((tokenId: string) => Outcome) | undefined;
  /** Loads the audit log with other filters or another page; left out where Audit log is not listed. */
  onAudit?: ((query: AuditQuery) => void) | undefined;
  /** A dialog already open, as when arriving from ⌘K. */
  initialDialog?: SettingsDialog | undefined;
};
