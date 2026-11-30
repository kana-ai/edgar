'use client';

import {
  UsageScreen,
  type CostLine,
  type ExportGrain,
  type Remote,
  type UsageData,
  type UsagePanel,
  type UsageTab,
} from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { loadUsageDay } from '#web/library/actions/usage/day';
import { sizeOf, usageHref } from '#web/library/rules/address';
import { remoteOf } from '#web/library/rules/outcome';
import { csvOf } from '#web/library/services/usage';

/** Usage's data, the run behind each ticket shown, and the frame's facts. */
export type UsageViewProps = {
  readonly usage: Remote<UsageData, 'unavailable'>;
  readonly runIds: Readonly<Record<string, string>>;
  readonly waitingCount: number;
};

/**
 * Saves the days or the steps of the page as a CSV file in the browser.
 * @param usage Usage's data.
 * @param grain Days or steps.
 */
function download(usage: Remote<UsageData, 'unavailable'>, grain: ExportGrain): void {
  if (usage.state === 'loading' || !usage.result.ok) return;
  const data = usage.result.value;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csvOf(data, grain)], { type: 'text/csv' }));
  link.download = data.export.file;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** The day open in the panel and its runs as far as they have loaded. */
type OpenDay = { readonly key: string; readonly runs: Remote<readonly CostLine[], 'unavailable'> };

/**
 * Keeps the open panel, and reads a day's runs each time a day opens; an answer for a day no longer open is dropped.
 * @returns The open panel, the open day's runs, and the way to open a panel.
 */
function usePanel() {
  const [panel, setPanel] = useState<UsagePanel | undefined>(undefined);
  const [day, setDay] = useState<OpenDay | undefined>(undefined);
  const [, startTransition] = useTransition();
  const open = (next: UsagePanel | undefined) => {
    setPanel(next);
    if (next?.kind !== 'day') return;
    setDay({ key: next.key, runs: { state: 'loading' } });
    startTransition(async () => {
      const runs = remoteOf(await loadUsageDay(next.key));
      setDay((current) => (current?.key === next.key ? { key: next.key, runs } : current));
    });
  };
  return { panel, dayRuns: day?.runs, open };
}

/**
 * Usage wired to the router: the tab, the open panel and the export live here, a run opens its Run page.
 * shortcut: the window is this month across every project, since the usage route takes no project; add a project filter when it does. edgar.toml sets no spending limit (its [limits] cap attempts, rounds, CI and pull requests, not money), so the screen has no limit to raise and offers no Add to run; a run waiting under the pull request limit shows on its Run page, not here. Stop run is not offered here either, since the usage route carries no run version for the cancel route; Stop stays on the Run page.
 * @param props Usage's data.
 * @returns The Usage screen.
 */
export function UsageView(props: UsageViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [tab, setTab] = useState<UsageTab>('run');
  const { panel, dayRuns, open } = usePanel();
  const [exporting, setExporting] = useState(false);
  return (
    <UsageScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      canChangeLimits={false}
      usage={props.usage}
      tab={tab}
      onTabChange={setTab}
      panel={panel}
      onPanel={open}
      dayRuns={dayRuns}
      exporting={exporting}
      onExportingChange={setExporting}
      onExport={(grain) => {
        download(props.usage, grain);
        setExporting(false);
      }}
      onReconnect={() => {
        router.refresh();
      }}
      onRetry={() => {
        router.refresh();
      }}
      onSetup={() => {
        router.push('/integrations');
      }}
      onOpenRun={(ticket) => {
        const runId = props.runIds[ticket];
        if (runId !== undefined) router.push(`/runs/${encodeURIComponent(runId)}`);
      }}
      onRunsPage={(page, size) => {
        router.push(usageHref({ page, size: sizeOf(String(size)) }));
      }}
      onRaiseLimit={() => {
        router.push('/settings');
      }}
    />
  );
}
