'use client';

import type { Outcome, OutputOf } from '@edgar/contracts';
import type { CodeProblem } from '@edgar/ui/field';
import {
  editConfig,
  SettingsScreen,
  type AuditData,
  type AuditQuery,
  type ConfigChange,
  type Remote,
  type NewModelKey,
  type Role,
  type SettingsConflict,
  type SettingsData,
  type SettingsScreenProps,
} from '@edgar/ui/screens';
import type { ConfirmationOutcome } from '@edgar/ui/surfaces';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { applySettings } from '#web/library/actions/settings/apply';
import { readAudit } from '#web/library/actions/settings/audit';
import { pauseNewWork, resumeNewWork } from '#web/library/actions/settings/pause';
import { leaveWorkspace, nameAccount } from '#web/library/actions/settings/account';
import {
  removeMember,
  revokeInvitation,
  sendInvitation,
  setMemberRole,
} from '#web/library/actions/settings/members';
import { addKey, removeKey, testKey, testWorkspaceKey } from '#web/library/actions/settings/keys';
import {
  linkSlack,
  setNotify,
  testEmail,
  unlinkSlack,
} from '#web/library/actions/settings/notifications';
import { previewSettings } from '#web/library/actions/settings/preview';
import { readSaved } from '#web/library/actions/settings/saved';
import { confirmationOf, sentenceOf } from '#web/library/rules/outcome';
import {
  preferenceCookieOf,
  startCookie,
  startOptions,
  zoneCookie,
  zoneOptionsOf,
  type Chosen,
} from '#web/library/rules/preferences';
import {
  changeStateOf,
  conflictOf,
  pageOf,
  pauseReasonOf,
  problemOf,
  settingProblemOf,
  testNoteOf,
  withGrant,
  type SavedSettings,
  type ShownPage,
  type ShownPages,
} from '#web/library/services/settings';
import { auditInputOf, auditOf } from '#web/library/services/audit';
import { copyText, useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

/** Settings' data, the saved edgar.toml a change starts from, the page in the address, and the frame's facts. */
export type SettingsViewProps = {
  readonly settings: Remote<SettingsData, 'unavailable'>;
  readonly saved: SavedSettings | undefined;
  readonly page: ShownPage;
  /** The workspace page asked for that only an Admin opens, and the Admin to ask. */
  readonly denied?: { readonly page: ShownPage; readonly admin: string } | undefined;
  readonly waitingCount: number;
  /** The pages this person may open. */
  readonly pages: ShownPages;
  /** What this browser chose in Preferences, with the zone clocks are shown in. */
  readonly chosen: Chosen;
};

/** edgar.toml being edited as text, and the first problem its check found. */
type Draft = { readonly text: string; readonly problem: CodeProblem | undefined };

const whereOf = {
  profile: 'Profile',
  preferences: 'Preferences',
  notifications: 'Notifications',
  general: 'General',
  members: 'Members',
  signin: 'Sign-in',
  models: 'Model access',
  budgets: 'Budgets',
  reminders: 'Reminders',
  keys: 'Model keys',
  pause: 'Pause new work',
  files: 'Files',
  audit: 'Audit log',
} as const satisfies Record<ShownPage, string>;

const restartNote = 'Saved to edgar.toml. edgard uses it after a restart.';
const savedNote = 'Saved. It applies at their next request.';

/** A save refused because edgar.toml changed first: the dialog, the text to write over theirs, and what to do with your change after. */
type Pending = {
  readonly view: SettingsConflict;
  readonly sha256: string;
  readonly content: string;
  readonly settle: () => void;
};

/** Opens the conflict dialog for a save refused as stale. */
type Raise = (saved: SavedSettings, content: string, settle: () => void) => void;

/**
 * Holds a save refused because edgar.toml changed first: reads the file as it is now, shows both sides, then writes yours over theirs or drops yours.
 * @returns The conflict, the dialog's handlers, and the way to open it.
 */
function useConflict() {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | undefined>(undefined);
  const raise: Raise = (saved, content, settle) => {
    readSaved().then((theirs) => {
      if (!theirs.ok) {
        say(sentenceOf(theirs.error), true);
        return;
      }
      const view = conflictOf(saved.content, theirs.value.content, content);
      setPending({ view, sha256: theirs.value.sha256, content, settle });
    }, reportError);
  };
  const handlers: Pick<SettingsScreenProps, 'onKeepEditing' | 'onOverwrite' | 'onReloadTheirs'> = {
    onKeepEditing: () => {
      setPending(undefined);
    },
    onOverwrite: () => {
      if (pending === undefined) return;
      setPending(undefined);
      applySettings(pending.sha256, pending.content).then((outcome) => {
        say(outcome.ok ? restartNote : sentenceOf(outcome.error), !outcome.ok);
        if (!outcome.ok) return;
        pending.settle();
        router.refresh();
      }, reportError);
    },
    onReloadTheirs: () => {
      pending?.settle();
      setPending(undefined);
      router.refresh();
    },
  };
  return { conflict: pending?.view, raise, handlers };
}

/**
 * Saves your name and takes you out of the workspace through their actions, then refreshes Settings.
 * @returns Profile's handlers; a refusal is shown in place.
 */
function useAccount(): Pick<SettingsScreenProps, 'onName' | 'onLeave'> {
  const router = useRouter();
  return {
    onName: (name: string) =>
      nameAccount(name).then((outcome) => {
        if (outcome.ok) {
          say('Your name is saved.', false);
          router.refresh();
        }
        return confirmationOf(outcome);
      }),
    onLeave: () =>
      leaveWorkspace().then((outcome) => {
        if (outcome.ok) {
          say('You left the workspace. Your model keys are removed.', false);
          router.refresh();
        }
        return confirmationOf(outcome);
      }),
  };
}

/**
 * Pauses and resumes new work through their actions, then refreshes Settings; a refusal is said in a toast.
 * @returns The Pause page's handlers.
 */
function usePause(): Pick<SettingsScreenProps, 'onPause' | 'onResume'> {
  const router = useRouter();
  const settle = (outcome: Outcome<OutputOf<'pause'>>) => {
    if (!outcome.ok) say(sentenceOf(outcome.error), true);
    else router.refresh();
  };
  return {
    onPause: (reason: string) => pauseNewWork(pauseReasonOf(reason)).then(settle),
    onResume: () => resumeNewWork().then(settle),
  };
}

/**
 * Changes members' roles, takes members out and invites people through the members and invitations routes, which apply at that person's next request; an invite of someone edgar.toml granted is cancelled by a grant of none through the change action, against the hash Settings read. The server lets only admins do any of it.
 * @param saved The saved file.
 * @returns The Members page's handlers.
 */
function useGrants(saved: SavedSettings | undefined) {
  const router = useRouter();
  const ungrant = async (email: string): Promise<ConfirmationOutcome> => {
    if (saved === undefined) return { ok: false, message: 'edgar.toml did not load.' };
    const outcome = await applySettings(saved.sha256, withGrant(saved.content, email, 'none'));
    if (!outcome.ok) return { ok: false, message: sentenceOf(outcome.error) };
    router.refresh();
    return { ok: true };
  };
  const invite = async (emails: readonly string[], role: Role): Promise<ConfirmationOutcome> => {
    for (const email of emails) {
      const changed = await setMemberRole(email, role);
      if (changed.ok) continue;
      if (changed.error.code !== 'not_found') return confirmationOf(changed);
      const sent = await sendInvitation(email, role);
      if (!sent.ok) return confirmationOf(sent);
    }
    say(savedNote, false);
    return { ok: true };
  };
  const cancel = async (email: string): Promise<void> => {
    const revoked = await revokeInvitation(email);
    if (revoked.ok || revoked.error.code !== 'not_found') {
      sayDone(confirmationOf(revoked));
      return;
    }
    const ungranted = await ungrant(email);
    say(ungranted.ok ? restartNote : ungranted.message, !ungranted.ok);
  };
  const sayDone = (outcome: ConfirmationOutcome) => {
    say(outcome.ok ? savedNote : outcome.message, !outcome.ok);
  };
  return {
    onInvite: invite,
    onRemove: (memberId: string) =>
      removeMember(memberId).then((outcome) => {
        const done = confirmationOf(outcome);
        if (done.ok) sayDone(done);
        return done;
      }),
    onRoleChange: (memberId: string, role: Role) => {
      setMemberRole(memberId, role).then(
        (outcome) => sayDone(confirmationOf(outcome)),
        reportError,
      );
    },
    onCancelInvite: (email: string) => {
      cancel(email).catch(reportError);
    },
  };
}

/**
 * Adds, tests and removes your own model keys through the keys actions, then reloads Settings; a key's value goes from the dialog to the action once and is kept nowhere here.
 * @param zone The zone clocks are shown in.
 * @returns The Model keys page's handlers.
 */
function useKeys(zone: string) {
  const router = useRouter();
  return {
    onAddKey: (key: NewModelKey) =>
      addKey(key).then((outcome) => {
        if (outcome.ok) {
          say('The key works and is added.', false);
          router.refresh();
        }
        return confirmationOf(outcome);
      }),
    onTestKey: (keyId: string) =>
      testKey(keyId).then((outcome) => {
        const note = outcome.ok
          ? testNoteOf(outcome.value, new Date(), zone)
          : { text: sentenceOf(outcome.error), failed: true };
        say(note.text, note.failed);
        router.refresh();
      }),
    onRemoveKey: (keyId: string) =>
      removeKey(keyId).then((outcome) => {
        if (outcome.ok) {
          say('The key is removed. Revoke it at the provider too.', false);
          router.refresh();
        }
        return confirmationOf(outcome);
      }),
  };
}

/**
 * Tests the workspace's model keys through their action, then reloads Settings, where the row shows what the test found; a refusal is said in a toast.
 * @returns Model access's handler.
 */
function useWorkspaceKeys(): Pick<SettingsScreenProps, 'onTestWorkspaceKey'> {
  const router = useRouter();
  return {
    onTestWorkspaceKey: (variable: string) =>
      testWorkspaceKey(variable).then((outcome) => {
        if (!outcome.ok) say(sentenceOf(outcome.error), true);
        router.refresh();
      }),
  };
}

/**
 * Changes your notifications through their actions, then reloads Settings, where the page shows the change; a refusal, such as no Slack account using your address, is said in a toast, and so is a link, whose confirming direct message is already on Slack.
 * @returns Notifications' handlers.
 */
function useNotifications(): Pick<
  SettingsScreenProps,
  'onNotify' | 'onSlackLink' | 'onSlackUnlink' | 'onEmailTest'
> {
  const router = useRouter();
  const settle = (outcome: Outcome<unknown>) => {
    if (!outcome.ok) say(sentenceOf(outcome.error), true);
    else router.refresh();
  };
  return {
    onNotify: (event, channel, on) => {
      setNotify({ event, channel, on }).then(settle, reportError);
    },
    onSlackLink: () => {
      linkSlack().then((outcome) => {
        if (outcome.ok) say('Linked. EDGAR sent you a direct message on Slack.', false);
        settle(outcome);
      }, reportError);
    },
    onSlackUnlink: () => {
      unlinkSlack().then(settle, reportError);
    },
    onEmailTest: () =>
      testEmail().then((outcome) => {
        const sent = outcome.ok ? `A test email is on its way to ${outcome.value.sentTo}.` : '';
        say(outcome.ok ? sent : sentenceOf(outcome.error), !outcome.ok);
      }),
  };
}

/**
 * Loads the audit log with other filters or another page through its action, and keeps that page in place of the one Settings loaded; a refusal is said in a toast and the page on screen stays.
 * @param loaded The page Settings loaded, when it did.
 * @param zone The zone clocks are shown in.
 * @returns The page on screen and Audit log's handler.
 */
function useAudit(
  loaded: AuditData | undefined,
  zone: string,
): { readonly audit: AuditData | undefined; readonly onAudit: (query: AuditQuery) => void } {
  const [shown, setShown] = useState<AuditData | undefined>(undefined);
  const audit = shown ?? loaded;
  return {
    audit,
    onAudit: (query) => {
      const now = new Date();
      readAudit(auditInputOf(query, now)).then((outcome) => {
        if (!outcome.ok) {
          say(sentenceOf(outcome.error), true);
          return;
        }
        setShown(auditOf(outcome.value, query, audit?.people ?? [], now, zone));
      }, reportError);
    },
  };
}

/**
 * Holds this browser's preferences: the appearance is the account menu's own, and the time zone and start page are kept in cookies; a new zone reloads the page so its times follow.
 * @param chosen What the cookies held when the page was drawn.
 * @returns The Preferences page's data and handlers.
 */
function usePreferences(
  chosen: Chosen,
): Pick<SettingsScreenProps, 'preferences' | 'onTheme' | 'onTimeZone' | 'onStartPage'> {
  const router = useRouter();
  const { theme, onTheme } = useShell();
  const [timeZone, setTimeZone] = useState(chosen.zoneChoice);
  const [startPage, setStartPage] = useState<string>(chosen.startPage);
  const timeZones = useMemo(() => zoneOptionsOf(chosen.workspaceZone), [chosen.workspaceZone]);
  return {
    preferences: { theme, timeZone, timeZones, startPage, startPages: startOptions },
    onTheme,
    onTimeZone: (zone: string) => {
      document.cookie = preferenceCookieOf(zoneCookie, zone);
      setTimeZone(zone);
      router.refresh();
    },
    onStartPage: (page: string) => {
      document.cookie = preferenceCookieOf(startCookie, page);
      setStartPage(page);
    },
  };
}

/**
 * Holds one setting changed on a page, and saves it through the apply action as a whole new edgar.toml.
 * @param saved The saved file.
 * @param where The page the change came from.
 * @param onOpenFiles Opens the Files page, the refusal's fix.
 * @param raise Opens the conflict dialog when edgar.toml changed first.
 * @returns The change and the change panel's handlers.
 */
function useRowChange(
  saved: SavedSettings | undefined,
  where: string,
  onOpenFiles: () => void,
  raise: Raise,
) {
  const router = useRouter();
  const [change, setChange] = useState<ConfigChange | undefined>(undefined);
  return {
    change,
    onEdit: (key: string, value: string) => {
      if (saved === undefined) return;
      const edit = editConfig(saved.content, key, value);
      const { diff, command } = edit;
      const effect = 'edgard uses it after a restart.';
      const state = { kind: 'editing' } as const;
      const problem = settingProblemOf(key, value, saved.content);
      const next = { key, value, file: 'edgar.toml', where, diff, command, effect, problem, state };
      setChange(edit.after === saved.content ? undefined : next);
    },
    onSave: () => {
      if (change === undefined || saved === undefined) return;
      const content = editConfig(saved.content, change.key, change.value).after;
      setChange({ ...change, state: changeStateOf(undefined) });
      applySettings(saved.sha256, content).then((outcome) => {
        if (!outcome.ok && outcome.error.code === 'stale') {
          setChange({ ...change, state: { kind: 'editing' } });
          raise(saved, content, () => {
            setChange(undefined);
          });
          return;
        }
        setChange({ ...change, state: changeStateOf(outcome) });
        if (outcome.ok) router.refresh();
      }, reportError);
    },
    onDiscard: () => {
      setChange(undefined);
    },
    onFix: () => {
      setChange(undefined);
      onOpenFiles();
    },
    onCloseChange: () => {
      setChange(undefined);
    },
  };
}

/**
 * Holds edgar.toml edited as text, checks it through the preview action once typing pauses, and saves it through the apply action.
 * @param saved The saved file.
 * @param raise Opens the conflict dialog when edgar.toml changed first.
 * @returns The draft and the Files page's handlers.
 */
function useFileDraft(saved: SavedSettings | undefined, raise: Raise) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const text = draft?.text;
  useEffect(() => {
    if (text === undefined || saved === undefined) return undefined;
    const timer = setTimeout(() => {
      previewSettings(saved.sha256, text).then((outcome) => {
        const problem = problemOf(saved.content, text, outcome);
        setDraft((current) => (current?.text === text ? { text, problem } : current));
      }, reportError);
    }, 400);
    return () => {
      clearTimeout(timer);
    };
  }, [text, saved]);
  return {
    draft,
    onFileChange: (_name: string, next: string) => {
      setDraft(next === saved?.content ? undefined : { text: next, problem: undefined });
    },
    onFileSave: () => {
      if (draft === undefined || saved === undefined) return;
      applySettings(saved.sha256, draft.text).then((outcome) => {
        if (!outcome.ok && outcome.error.code === 'stale') {
          raise(saved, draft.text, () => {
            setDraft(undefined);
          });
          return;
        }
        if (!outcome.ok) {
          say(sentenceOf(outcome.error), true);
          return;
        }
        say('edgar.toml is written. edgard uses it after a restart.', false);
        setDraft(undefined);
        router.refresh();
      }, reportError);
    },
    onFileDiscard: () => {
      setDraft(undefined);
    },
  };
}

/**
 * Puts what this page holds into Settings' data: the draft into the file the Files page shows, and the audit log's page on screen.
 * @param settings Settings' data.
 * @param draft The draft, when there is one.
 * @param audit The audit log's page on screen, when it loaded.
 * @returns The data with the draft and its problem on edgar.toml, and the audit page.
 */
function withLocal(
  settings: Remote<SettingsData, 'unavailable'>,
  draft: Draft | undefined,
  audit: AuditData | undefined,
): Remote<SettingsData, 'unavailable'> {
  if (settings.state === 'loading' || !settings.result.ok) return settings;
  const data = settings.result.value;
  const files =
    draft === undefined
      ? data.files
      : data.files.map((entry) =>
          entry.name === 'edgar.toml'
            ? { ...entry, draft: draft.text, problem: draft.problem }
            : entry,
        );
  return { state: 'loaded', result: { ok: true, value: { ...data, files, audit } } };
}

/**
 * Settings wired to the address and the settings actions: Profile, Preferences, Notifications and Model keys for everyone, and General, Members, Model access, Budgets, Reminders, Pause new work, Files and Audit log for an admin, with one change at a time saved to edgar.toml and members' roles as its [access] grants.
 * @param props Settings' data and the page.
 * @returns The Settings screen.
 */
export function SettingsView(props: SettingsViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const open = (page: ShownPage) => {
    router.push(`/settings?page=${page}`);
  };
  const stale = useConflict();
  const row = useRowChange(
    props.saved,
    whereOf[props.page],
    () => {
      open('files');
    },
    stale.raise,
  );
  const files = useFileDraft(props.saved, stale.raise);
  const grants = useGrants(props.saved);
  const pause = usePause();
  const keys = useKeys(props.chosen.zone);
  const workspaceKeys = useWorkspaceKeys();
  const account = useAccount();
  const notifications = useNotifications();
  const preferences = usePreferences(props.chosen);
  const loaded =
    props.settings.state === 'loaded' && props.settings.result.ok
      ? props.settings.result.value.audit
      : undefined;
  const audit = useAudit(loaded, props.chosen.zone);
  return (
    <SettingsScreen
      {...stale.handlers}
      conflict={stale.conflict}
      {...pause}
      {...row}
      {...files}
      {...grants}
      {...keys}
      {...workspaceKeys}
      {...account}
      {...notifications}
      {...preferences}
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      settings={withLocal(props.settings, files.draft, audit.audit)}
      onAudit={audit.onAudit}
      page={props.page}
      denied={props.denied}
      pages={props.pages}
      onPage={(next) => {
        open(pageOf(next, props.pages));
      }}
      onCopy={(text) => {
        copyText(text, 'Copied', say);
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
