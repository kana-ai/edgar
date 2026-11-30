'use client';

import { RunsScreen, type FilterKey, type RunsTab } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  firstPage,
  runsHref,
  sizeOf,
  withFilter,
  type RunsAddress,
} from '#web/library/rules/address';
import { labelsOf } from '#web/library/rules/runs';
import type { RunsLoad } from '#web/library/services/runs';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';

/** The Runs table, the address it came from, and the count on Home. */
export type RunsViewProps = RunsLoad & {
  readonly address: RunsAddress;
  readonly waitingCount: number;
  /** Whether the table shows each run's estimated cost: only to an Admin. */
  readonly costs: boolean;
};

/**
 * Builds the handlers that move to another Runs address: a new tab, filter or page size starts again from the first page with the search as typed, and a page number keeps the rest.
 * @param address The address now.
 * @param query The search as typed.
 * @param router The router.
 * @returns The tab, filter and page handlers.
 */
function movesOf(address: RunsAddress, query: string, router: ReturnType<typeof useRouter>) {
  const fresh = (change: Partial<RunsAddress>) =>
    runsHref({ ...address, ticket: query, page: firstPage.page, ...change });
  return {
    onTabChange: (tab: RunsTab) => {
      router.push(fresh({ tab }));
    },
    onFilter: (key: FilterKey, value: string) => {
      router.push(fresh(withFilter(address, key, value)));
    },
    onClearFilter: (key: FilterKey) => {
      router.push(fresh(withFilter(address, key, undefined)));
    },
    onPageChange: (page: number) => {
      router.push(runsHref({ ...address, page }));
    },
    onPageSizeChange: (size: number) => {
      router.push(fresh({ size: sizeOf(String(size)) }));
    },
  };
}

/**
 * Runs wired to the router: the tab, the ticket searched for, the filters and the page live in the address, so the server draws each.
 * shortcut: the ticket search matches one ticket exactly.
 * @param props The table and its address.
 * @returns The Runs screen.
 */
export function RunsView(props: RunsViewProps) {
  const { address } = props;
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [query, setQuery] = useState(address.ticket);
  const [, startTransition] = useTransition();
  return (
    <RunsScreen
      {...movesOf(address, query, router)}
      nav={nav}
      accountName={accountName}
      waitingCount={props.waitingCount}
      runs={props.runs}
      costs={props.costs}
      tab={address.tab}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        startTransition(() => {
          router.replace(runsHref({ ...address, ticket: next.trim(), page: firstPage.page }));
        });
      }}
      filters={labelsOf(address)}
      choices={props.choices}
      notes={props.notes}
      onClearAll={() => {
        setQuery('');
        router.push(runsHref({ tab: address.tab, ticket: '', ...firstPage, size: address.size }));
      }}
      onOpenRun={(id) => {
        router.push(`/runs/${encodeURIComponent(id)}`);
      }}
      onSetup={() => {
        router.push('/integrations');
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
