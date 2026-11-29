'use client';

import type { CodeProblem } from '@edgar/ui/field';
import {
  editConfig,
  SettingsScreen,
  type ConfigChange,
  type Remote,
  type DoctorCheck,
  type Member,
  type NewModelKey,
  type Role,
  type SettingsConflict,
  type SettingsData,
  type SettingsScreenProps,
} from '@edgar/ui/screens';
import type { ConfirmationOutcome } from '@edgar/ui/surfaces';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { applySettings } from '#web/library/actions/settings/apply';
import { pauseNewWork, resumeNewWork } from '#web/library/actions/settings/pause';
import { loadChecks } from '#web/library/actions/settings/checks';
import { addKey, removeKey, testKey } from '#web/library/actions/settings/keys';
import { loadMembers } from '#web/library/actions/settings/members';
import { previewSettings } from '#web/library/actions/settings/preview';
import { readSaved } from '#web/library/actions/settings/saved';
import { confirmationOf, sentenceOf } from '#web/library/rules/outcome';
import {
  changeStateOf,
  conflictOf,
  checkRowsOf,
  memberRowsOf,
  pageNote,
  pageOf,
  problemOf,
  settingProblemOf,
  testNoteOf,
  withGrant,
  type PageMark,
  type SavedSettings,
  type ShownPage,
  type ShownPages,
} from '#web/library/services/settings';
import { usePages } from '#web/components/shell/pages';
import { copyText, useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

/** Settings' data, the saved edgar.toml a change starts from, the page in the address, and the frame's facts. */
export type SettingsViewProps = {
  readonly settings: Remote<SettingsData, 'unavailable'>;
  readonly saved: SavedSettings | undefined;
  readonly page: ShownPage;
  readonly waitingCount: number;
  /** The signed-in email, to mark your own row on a later page of members. */
  readonly email: string;
  readonly members: PageMark;
  readonly checks: PageMark;
  /** The pages this person may open. */
  readonly pages: ShownPages;
  /** The zone clocks are shown in. */
  readonly zone: string;
};

/** edgar.toml being edited as text, and the first problem its check found. */
type Draft = { readonly text: string; readonly problem: CodeProblem | undefined };

const whereOf = {
  general: 'General',
  members: 'Members',
  keys: 'Model keys',
  pause: 'Pause new work',
  files: 'Files',
} as const satisfies Record<ShownPage, string>;

const restartNote = 'Saved to edgar.toml. edgard uses it after a restart.';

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
 * Pauses and resumes new work through their actions, then refreshes Settings; a refusal is said on screen.
 * @returns The Pause page's handlers.
 */
function usePause(): Pick<SettingsScreenProps, 'onPause' | 'onResume'> {
  const router = useRouter();
  return {
    onPause: async (reason: string): Promise<ConfirmationOutcome> => {
      const outcome = await pauseNewWork(reason);
      if (!outcome.ok) return { ok: false, message: sentenceOf(outcome.error) };
      router.refresh();
      return { ok: true };
    },
    onResume: () => {
      void resumeNewWork().then((outcome) => {
        if (!outcome.ok) say(sentenceOf(outcome.error), true);
        else router.refresh();
      });
    },
  };
}

/**
 * Writes members' grants to edgar.toml through the change action, one change at a time against the hash Settings read, so a second writer is refused as stale; the server lets only admins write.
 * @param saved The saved file.
 * @returns The Members page's handlers.
 */
function useGrants(saved: SavedSettings | undefined) {
  const router = useRouter();
  const grant = async (
    emails: readonly string[],
    role: Role | 'none',
  ): Promise<ConfirmationOutcome> => {
    if (saved === undefined) return { ok: false, message: 'edgar.toml did not load.' };
    const content = emails.reduce((text, email) => withGrant(text, email, role), saved.content);
    const outcome = await applySettings(saved.sha256, content);
    if (!outcome.ok) return { ok: false, message: sentenceOf(outcome.error) };
    router.refresh();
    return { ok: true };
  };
  const saySaved = (outcome: ConfirmationOutcome) => {
    say(outcome.ok ? restartNote : outcome.message, !outcome.ok);
  };
  return {
    onInvite: (emails: readonly string[], role: Role) =>
      grant(emails, role).then((outcome) => {
        if (outcome.ok) saySaved(outcome);
        return outcome;
      }),
    onRemove: (memberId: string) =>
      grant([memberId], 'none').then((outcome) => {
        if (outcome.ok) saySaved(outcome);
        return outcome;
      }),
    onRoleChange: (memberId: string, role: Role) => {
      grant([memberId], role).then(saySaved, reportError);
    },
    onCancelInvite: (email: string) => {
      grant([email], 'none').then(saySaved, reportError);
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
      const problem = settingProblemOf(key, value);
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
 * Puts the draft into the file the Files page shows.
 * @param settings Settings' data.
 * @param draft The draft, when there is one.
 * @returns The data with the draft and its problem on edgar.toml.
 */
function withDraft(
  settings: Remote<SettingsData, 'unavailable'>,
  draft: Draft | undefined,
): Remote<SettingsData, 'unavailable'> {
  if (draft === undefined || settings.state === 'loading' || !settings.result.ok) return settings;
  const data = settings.result.value;
  const files = data.files.map((entry) =>
    entry.name === 'edgar.toml' ? { ...entry, draft: draft.text, problem: draft.problem } : entry,
  );
  return { state: 'loaded', result: { ok: true, value: { ...data, files } } };
}

/**
 * Puts the members and checks loaded after the first page under the first page's rows.
 * @param settings Settings' data.
 * @param members The later members.
 * @param checks The later checks.
 * @returns The data with every loaded row.
 */
function withLater(
  settings: Remote<SettingsData, 'unavailable'>,
  members: readonly Member[],
  checks: readonly DoctorCheck[],
): Remote<SettingsData, 'unavailable'> {
  if (settings.state === 'loading' || !settings.result.ok) return settings;
  const data = settings.result.value;
  const general = { ...data.general, checks: [...(data.general.checks ?? []), ...checks] };
  const value = { ...data, general, members: [...data.members, ...members] };
  return { state: 'loaded', result: { ok: true, value } };
}

/**
 * Holds the later pages of Members and of General's checks, and their Load more while there is a next page.
 * @param props Settings' data and where each list stands.
 * @returns The data with every loaded row, and each list's Load more.
 */
function useLater(props: SettingsViewProps) {
  const members = usePages(props.settings, props.members, loadMembers);
  const checks = usePages(props.settings, props.checks, loadChecks);
  const memberRows = memberRowsOf(members.rows, props.email, props.saved?.content ?? '');
  const settings = withLater(props.settings, memberRows, checkRowsOf(checks.rows));
  const data =
    settings.state === 'loaded' && settings.result.ok ? settings.result.value : undefined;
  const shown = { members: data?.members.length ?? 0, checks: data?.general.checks?.length ?? 0 };
  return {
    settings,
    membersMore:
      members.more === undefined
        ? undefined
        : { ...members.more, note: pageNote(shown.members, props.members.count, 'members') },
    checksMore:
      checks.more === undefined
        ? undefined
        : { ...checks.more, note: pageNote(shown.checks, props.checks.count, 'checks') },
  };
}

/**
 * Settings wired to the address and the settings actions: General, Members and Files for an admin, with one change at a time saved to edgar.toml and members' roles as its [access] grants, and Model keys for everyone.
 * shortcut: Budgets, Reminders and Pause have no route, so the kit does not list them; list them when their routes land.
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
  const keys = useKeys(props.zone);
  const later = useLater(props);
  return (
    <SettingsScreen
      {...stale.handlers}
      conflict={stale.conflict}
      {...pause}
      {...row}
      {...files}
      {...grants}
      {...keys}
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      settings={withDraft(later.settings, files.draft)}
      membersMore={later.membersMore}
      checksMore={later.checksMore}
      page={props.page}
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
