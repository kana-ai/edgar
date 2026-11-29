'use client';

import { HomeScreen, type HomeData, type HomeFilter, type Remote } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { decideApproval } from '#web/library/actions/runs/decide';
import { firstPage, homeHref, runsHref } from '#web/library/rules/address';
import type { HomeLoad } from '#web/library/services/home';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

/** Home's data, whether the signed-in person only views, and the count of runs waiting on them. */
export type HomeViewProps = HomeLoad & { readonly viewer: boolean; readonly waitingCount: number };

/**
 * Shows the filtered runs: everyone's, or only the signed-in person's.
 * @param home Everyone's runs.
 * @param mine The person's runs, when the list loaded.
 * @param filter The filter picked.
 * @returns What Home draws.
 */
function filtered(
  home: HomeLoad['home'],
  mine: HomeData | undefined,
  filter: HomeFilter,
): Remote<HomeData, 'unavailable'> {
  if (filter === 'everyone' || mine === undefined) return home;
  return { state: 'loaded', result: { ok: true, value: mine } };
}

/**
 * Builds the handler that approves or denies the selected run's approval and says how it went in a toast.
 * @param selected The selected run.
 * @returns The handler; it does nothing when the run waits on no approval.
 */
function decider(selected: HomeLoad['selected']) {
  return (decision: 'approve' | 'deny') => {
    if (selected?.decision === undefined) return;
    decideApproval(selected.decision.approvalId, selected.decision.version, decision, '').then(
      (outcome) => {
        if (outcome.ok) say(decision === 'approve' ? 'Approved' : 'Denied', false);
        else say(outcome.error, true);
      },
      reportError,
    );
  };
}

/**
 * Home wired to the router and the decision action: the project and the selected run live in the address, so the server draws the groups and the panel.
 * @param props Home's data.
 * @returns The Home screen.
 */
export function HomeView(props: HomeViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [filter, setFilter] = useState<HomeFilter>('everyone');
  const { selected, project } = props;
  const decide = decider(selected);
  return (
    <HomeScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      home={filtered(props.home, props.mine, filter)}
      filter={filter}
      onFilterChange={setFilter}
      mineCount={props.mineCount}
      spend={props.spend}
      project={project}
      projects={props.projects}
      onProjectChange={(next) => {
        router.push(homeHref({ project: next }));
      }}
      viewer={props.viewer}
      selectedKey={selected?.key}
      onSelect={(key) => {
        router.push(homeHref({ project, run: key }), { scroll: false });
      }}
      panel={
        selected === undefined ? undefined : { summary: selected.summary, need: selected.need }
      }
      onClosePanel={() => {
        router.push(homeHref({ project }), { scroll: false });
      }}
      onOpenRun={(key) => {
        router.push(`/runs/${encodeURIComponent(key)}`);
      }}
      onAnswer={(key) => {
        router.push(`/runs/${encodeURIComponent(key)}/answer`);
      }}
      onApprove={() => {
        decide('approve');
      }}
      onDeny={() => {
        decide('deny');
      }}
      onRetry={() => {
        router.refresh();
      }}
      onOpenRuns={() => {
        router.push('/runs');
      }}
      onSeeAll={(group) => {
        const finished = group === 'finished';
        const tab = finished ? 'all' : group;
        const stage = finished ? group : undefined;
        router.push(runsHref({ tab, stage, ticket: '', ...firstPage, project }));
      }}
    />
  );
}
