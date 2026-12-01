'use client';

import { type FeederData, FeederScreen, type FeederScreenProps } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';
import { pauseFeeder, resumeFeeder } from '#web/library/actions/feeders/switch';
import { feederHref, sizeOf } from '#web/library/rules/address';
import { sentenceOf } from '#web/library/rules/outcome';

/** One page of a feeder, or its loading or failed state, and the frame's facts; only an Admin reaches this screen. */
export type FeederViewProps = {
  readonly feeder: FeederScreenProps['feeder'];
  readonly waitingCount: number;
};

/**
 * The feeder page wired to its routes, each control acting only on a loaded feeder: an item opens its panel and its run, the switch pauses the project's feeders of the mount with a reason or resumes them, the pager moves to another page or size, and the project picker shows another project the mount feeds.
 * @param props The feeder's page, or its loading or failed state.
 * @returns The feeder screen.
 */
export function FeederView(props: FeederViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(undefined);
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [switching, startSwitching] = useTransition();
  const shown =
    props.feeder.state === 'loaded' && props.feeder.result.ok
      ? props.feeder.result.value
      : undefined;
  const withFeeder = (act: (feeder: FeederData) => void) => {
    if (shown !== undefined) act(shown);
  };
  const turn = (act: () => ReturnType<typeof resumeFeeder>, done: string) => {
    startSwitching(async () => {
      const outcome = await act();
      say(outcome.ok ? done : sentenceOf(outcome.error), !outcome.ok);
      if (outcome.ok) router.refresh();
    });
  };
  const go = (feeder: FeederData, project: string, page: number, size: number) => {
    router.push(feederHref(feeder.id, project, { page, size: sizeOf(String(size)) }));
  };
  return (
    <FeederScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      feeder={props.feeder}
      selectedItemId={selectedItemId}
      confirmingPause={confirmingPause}
      switching={switching}
      onConfirmingPauseChange={setConfirmingPause}
      onSelectItem={setSelectedItemId}
      onPause={(reason) => {
        withFeeder(({ id, name, project }) => {
          turn(() => pauseFeeder(project, id, reason), `Paused ${name} for ${project}`);
        });
      }}
      onResume={() => {
        withFeeder(({ id, name, project, paused }) => {
          if (paused !== undefined)
            turn(() => resumeFeeder(project, id), `Resumed ${name} for ${project}`);
        });
      }}
      onOpenRun={(runId) => {
        router.push(`/runs/${encodeURIComponent(runId)}`);
      }}
      onPageChange={(next) => {
        withFeeder((feeder) => {
          go(feeder, feeder.project, next, feeder.page.size);
        });
      }}
      onPageSizeChange={(size) => {
        withFeeder((feeder) => {
          go(feeder, feeder.project, 1, size);
        });
      }}
      onProjectChange={(next) => {
        withFeeder((feeder) => {
          go(feeder, next, 1, feeder.page.size);
        });
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
