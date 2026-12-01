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
import { addCheckOf, copiedCommand } from '#web/library/services/integrations';

/** Integrations' data, whether the person may act, and the frame's facts. */
export type IntegrationsViewProps = {
  readonly integrations: Remote<IntegrationsData, 'unavailable'>;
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
 * shortcut: reconnecting an extension has no route, so a fix only copies its command. Pausing a feed has routes, per project and mount, but no read route says whether a feed is paused, so a feeder row has no switch; pause the whole workspace in Settings meanwhile, and add the switch once a route sends each feed's state.
 * @param props Integrations' data.
 * @returns The Integrations screen.
 */
export function IntegrationsView(props: IntegrationsViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [checking, startTransition] = useTransition();
  const adding = useAddition(props.choices, props.integrations, checking);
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
      integrations={checked(props.integrations, checking)}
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
