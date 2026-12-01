'use client';

import { type ErrorsData, ErrorsScreen, type ErrorsScreenProps } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { errorsHref, sizeOf, type ErrorsAddress } from '#web/library/rules/address';

/** One page of the Errors screen, or its loading or failed state, and the frame's facts; only an Admin reaches this screen. */
export type ErrorsViewProps = {
  readonly errors: ErrorsScreenProps['errors'];
  readonly waitingCount: number;
};

/**
 * The Errors page wired to its routes, each control acting only on a loaded page: a row opens its panel and its run, the Source and Project filters and Clear filters change the address, and the pager moves to another page or size.
 * @param props The page, or its loading or failed state.
 * @returns The Errors screen.
 */
export function ErrorsView(props: ErrorsViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const shown =
    props.errors.state === 'loaded' && props.errors.result.ok
      ? props.errors.result.value
      : undefined;
  const go = (change: (page: ErrorsData) => ErrorsAddress) => {
    if (shown !== undefined) router.push(errorsHref(change(shown)));
  };
  const at = (page: ErrorsData) => ({
    ...page.filters,
    page: page.page.index,
    size: sizeOf(String(page.page.size)),
  });
  return (
    <ErrorsScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      errors={props.errors}
      selectedId={selectedId}
      onSelect={setSelectedId}
      onOpenRun={(runId) => {
        router.push(`/runs/${encodeURIComponent(runId)}`);
      }}
      onFiltersChange={(filters) => {
        go((page) => ({ ...at(page), source: filters.source, project: filters.project, page: 1 }));
      }}
      onPageChange={(next) => {
        go((page) => ({ ...at(page), page: next }));
      }}
      onPageSizeChange={(size) => {
        go((page) => ({ ...at(page), page: 1, size: sizeOf(String(size)) }));
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
