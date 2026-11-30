'use client';

import {
  type AddChoice,
  type AddExtension,
  IntegrationsScreen,
  type IntegrationsData,
  type Remote,
  type SetupStep,
} from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { copyText, useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';
import { usePages } from '#web/components/shell/pages';
import { loadExtensions } from '#web/library/actions/integrations/extensions';
import { addCheckOf, copiedCommand, integrationsOf } from '#web/library/services/integrations';
import { pageNote, type PageMark } from '#web/library/services/settings';

/** Integrations' data, whether the person may act, and the frame's facts. */
export type IntegrationsViewProps = {
  readonly integrations: Remote<IntegrationsData, 'unavailable'>;
  /** Where the list stands after its first page. */
  readonly page: PageMark;
  /** The built-in extensions still to add, each with its change to edgar.config.ts. */
  readonly choices: readonly AddChoice[];
  readonly canManage: boolean;
  readonly waitingCount: number;
};

const setup: readonly SetupStep[] = [
  {
    id: 'mount',
    title: 'Mount an extension in edgar.config.ts',
    help: 'Add it to extensions on the server and restart edgard; the doctor checks it here.',
    cli: 'edgar extensions',
    action: 'Check again',
    primary: true,
  },
];

/**
 * Marks the list as being checked while the page draws again with a fresh doctor run.
 * @param integrations Integrations' data.
 * @param checking True while the refresh runs.
 * @returns The data with its checking flag.
 */
function checked(
  integrations: Remote<IntegrationsData, 'unavailable'>,
  checking: boolean,
): Remote<IntegrationsData, 'unavailable'> {
  if (integrations.state === 'loading' || !integrations.result.ok) return integrations;
  return {
    state: 'loaded',
    result: { ok: true, value: { ...integrations.result.value, checking } },
  };
}

/**
 * Puts the extensions loaded after the first page under the first page's rows, with their panels.
 * @param integrations Integrations' data.
 * @param later The later page's data.
 * @returns The data with every loaded extension.
 */
function withLater(
  integrations: Remote<IntegrationsData, 'unavailable'>,
  later: IntegrationsData,
): Remote<IntegrationsData, 'unavailable'> {
  if (integrations.state === 'loading' || !integrations.result.ok) return integrations;
  const data = integrations.result.value;
  const value = {
    ...data,
    extensions: [...data.extensions, ...later.extensions],
    details: { ...data.details, ...later.details },
  };
  return { state: 'loaded', result: { ok: true, value } };
}

/**
 * Holds the later pages of extensions, and Load more while there is a next page.
 * @param props Integrations' data and where the list stands.
 * @returns The data with every loaded extension, and Load more.
 */
function useLater(props: IntegrationsViewProps) {
  const later = usePages(props.integrations, props.page, loadExtensions);
  const page = integrationsOf({ mounts: [...later.rows], count: props.page.count });
  const integrations = withLater(props.integrations, page);
  const shown =
    integrations.state === 'loaded' && integrations.result.ok
      ? integrations.result.value.extensions.length
      : 0;
  return {
    integrations,
    more:
      later.more === undefined
        ? undefined
        : { ...later.more, note: pageNote(shown, props.page.count, 'extensions') },
  };
}

/**
 * Holds the Add an extension panel: open or not, the picked extension, and whether Check ran since the pick. The picked one is read from the fresh choices while it is still offered, so a saved edgar.config.ts shows in its change.
 * @param choices The built-in extensions still to add.
 * @param integrations Integrations' data after the latest doctor run.
 * @param checking True while the doctor runs again.
 * @returns The panel's data, undefined while it is closed, and its handlers.
 */
function useAddition(
  choices: readonly AddChoice[],
  integrations: Remote<IntegrationsData, 'unavailable'>,
  checking: boolean,
) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<AddChoice | undefined>(undefined);
  const [checked, setChecked] = useState(false);
  const current = choices.find((choice) => choice.id === picked?.id) ?? picked;
  const data =
    integrations.state === 'loaded' && integrations.result.ok
      ? integrations.result.value
      : undefined;
  const check =
    current === undefined || !checked || data === undefined
      ? undefined
      : addCheckOf(current, choices, data, checking);
  const addition: AddExtension | undefined = open
    ? {
        choices,
        ...(current === undefined ? {} : { picked: current }),
        ...(check === undefined ? {} : { check }),
      }
    : undefined;
  return {
    addition,
    start: () => {
      setOpen(true);
    },
    cancel: () => {
      setOpen(false);
      setPicked(undefined);
      setChecked(false);
    },
    pick: (id: string) => {
      setPicked(choices.find((choice) => choice.id === id));
      setChecked(false);
    },
    checked: () => {
      setChecked(open && current !== undefined);
    },
  };
}

/**
 * Integrations wired to the router: a row opens its panel, a failing row's fix copies the command the doctor names, Check all runs the doctor again by drawing the page anew, and Add extension guides an admin through the change to edgar.config.ts, which EDGAR never writes.
 * shortcut: reconnecting and pausing an extension have no route, so a fix only copies its command and a feeder row has no switch; pause the whole workspace in Settings meanwhile.
 * @param props Integrations' data.
 * @returns The Integrations screen.
 */
export function IntegrationsView(props: IntegrationsViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [checking, startTransition] = useTransition();
  const later = useLater(props);
  const adding = useAddition(props.choices, later.integrations, checking);
  const refresh = () => {
    startTransition(() => {
      router.refresh();
    });
  };
  return (
    <IntegrationsScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      canManage={props.canManage}
      integrations={checked(later.integrations, checking)}
      more={later.more}
      setup={setup}
      selectedId={selectedId}
      addition={adding.addition}
      onSelect={setSelectedId}
      onOpenFeeder={setSelectedId}
      onAction={(_id, action) => {
        const command = copiedCommand(action);
        if (command !== undefined) copyText(command, 'Copied', say);
      }}
      onCheckAll={() => {
        adding.checked();
        refresh();
      }}
      onAdd={adding.start}
      onCancelAdd={adding.cancel}
      onPickExtension={adding.pick}
      onCopy={(text) => {
        copyText(text, 'Copied', say);
      }}
      onSetupStep={refresh}
      onRetry={refresh}
      onReconnect={refresh}
    />
  );
}
