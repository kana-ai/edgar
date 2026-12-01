'use client';

import { FeederScreen, type FeederData } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';
import { loadFeederItems } from '#web/library/actions/feeders/items';
import { pauseFeeder, resumeFeeder } from '#web/library/actions/feeders/switch';
import { sentenceOf } from '#web/library/rules/outcome';

/** One feeder's first page and the frame's facts; only an Admin reaches this screen. */
export type FeederViewProps = {
  readonly feeder: FeederData;
  /** Where the next page of items starts, null on the last page. */
  readonly cursor: string | null;
  readonly waitingCount: number;
};

/** The pages Load more added after the first, where the next starts, and how many items there are in all. */
type Extra = Pick<FeederData, 'items' | 'details'> & {
  readonly cursor: string | null;
  readonly count: number;
};

/**
 * Holds the pages Load more adds after the first, which the server draws anew on each refresh; an item the first page now holds shows once.
 * @param first The first page, as the server drew it last.
 * @param cursor Where the page after the first starts.
 * @returns The feeder with every page so far, whether a page is on its way, and the loader.
 */
function usePages(first: FeederData, cursor: string | null) {
  const [extra, setExtra] = useState<Extra | undefined>(undefined);
  const [loading, startLoading] = useTransition();
  const next = extra === undefined ? cursor : extra.cursor;
  const firstIds = new Set(first.items.map((item) => item.id));
  const added = (extra?.items ?? []).filter((item) => !firstIds.has(item.id));
  const items = [...first.items, ...added];
  const more =
    extra === undefined
      ? first.more
      : extra.cursor === null
        ? undefined
        : `${items.length} of ${extra.count} items`;
  const feeder: FeederData = {
    ...first,
    items,
    details: { ...extra?.details, ...first.details },
    more,
  };
  const loadMore = () => {
    if (next === null || loading) return;
    startLoading(async () => {
      const page = await loadFeederItems(first.id, first.project, next);
      if (!page.ok) {
        say(sentenceOf(page.error), true);
        return;
      }
      setExtra((current) => ({
        items: [...(current?.items ?? []), ...page.value.items],
        details: { ...current?.details, ...page.value.details },
        cursor: page.value.cursor,
        count: page.value.count,
      }));
    });
  };
  return { feeder, loading, loadMore };
}

/**
 * The feeder page wired to its routes: an item opens its panel and its run, the switch pauses the project's feeders of the mount with a reason or resumes them, Load more adds the next page, and the project picker shows another project the mount feeds.
 * @param props The feeder's first page.
 * @returns The feeder screen.
 */
export function FeederView(props: FeederViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const pages = usePages(props.feeder, props.cursor);
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(undefined);
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [switching, startSwitching] = useTransition();
  const { id: mount, project, name } = props.feeder;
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
      feeder={pages.feeder}
      selectedItemId={selectedItemId}
      confirmingPause={confirmingPause}
      switching={switching}
      loadingMore={pages.loading}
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
      onLoadMore={pages.loadMore}
      onProjectChange={(next) => {
        router.push(
          `/integrations/feeders/${encodeURIComponent(mount)}?project=${encodeURIComponent(next)}`,
        );
      }}
    />
  );
}
