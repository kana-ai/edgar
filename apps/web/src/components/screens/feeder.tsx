'use client';

import { FeederScreen, type FeederData } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';
import { pauseFeeder, resumeFeeder } from '#web/library/actions/feeders/switch';
import { feederHref, sizeOf } from '#web/library/rules/address';
import { sentenceOf } from '#web/library/rules/outcome';

/** One page of a feeder and the frame's facts; only an Admin reaches this screen. */
export type FeederViewProps = {
  readonly feeder: FeederData;
  readonly waitingCount: number;
};

/**
 * The feeder page wired to its routes: an item opens its panel and its run, the switch pauses the project's feeders of the mount with a reason or resumes them, the pager moves to another page or size, and the project picker shows another project the mount feeds.
 * @param props The feeder's page.
 * @returns The feeder screen.
 */
export function FeederView(props: FeederViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(undefined);
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [switching, startSwitching] = useTransition();
  const { id: mount, project, name, page } = props.feeder;
  const paused = props.feeder.paused !== undefined;
  const turn = (act: () => ReturnType<typeof resumeFeeder>, done: string) => {
    startSwitching(async () => {
      const outcome = await act();
      say(outcome.ok ? done : sentenceOf(outcome.error), !outcome.ok);
      if (outcome.ok) router.refresh();
    });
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
        turn(() => pauseFeeder(project, mount, reason), `Paused ${name} for ${project}`);
      }}
      onResume={() => {
        if (paused) turn(() => resumeFeeder(project, mount), `Resumed ${name} for ${project}`);
      }}
      onOpenRun={(runId) => {
        router.push(`/runs/${encodeURIComponent(runId)}`);
      }}
      onPageChange={(next) => {
        router.push(feederHref(mount, project, { page: next, size: sizeOf(String(page.size)) }));
      }}
      onPageSizeChange={(size) => {
        router.push(feederHref(mount, project, { page: 1, size: sizeOf(String(size)) }));
      }}
      onProjectChange={(next) => {
        router.push(feederHref(mount, next, { page: 1, size: sizeOf(String(page.size)) }));
      }}
    />
  );
}
