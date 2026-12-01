import { useEffect } from 'react';
import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, ScreenFrame, type ScreenNav, useWidth } from '#ui/screens/frame/index';
import {
  type ActiveFilters,
  FilterBar,
  type FilterChoices,
  type FilterKey,
  type FilterNotes,
} from './filter-bar';
import { RunsHeader, type RunsTab } from './runs-header';
import { RunsSkeleton } from './runs-skeleton';
import type { RunActions } from './run-footer';
import { type Fit, type RunRow, type RunsPage, RunsTable } from './runs-table';

/** One page of the Runs table, the count of each tab and the tally. */
export type RunsData = {
  readonly rows: readonly RunRow[];
  /** What each tab matches under the filters set; left out while unknown. */
  readonly counts?: Readonly<Record<RunsTab, number>> | undefined;
  /** "312 runs". */
  readonly summary: string;
  readonly page: RunsPage;
};

export type RunsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  runs: Remote<RunsData, 'unavailable'>;
  /** Whether the table shows each run's estimated cost: only to an Admin. */
  costs: boolean;
  tab: RunsTab;
  onTabChange: (tab: RunsTab) => void;
  query: string;
  onQueryChange: (query: string) => void;
  filters: ActiveFilters;
  /** What each filter's picker offers. */
  choices: FilterChoices;
  /** A line under some filters' pickers, such as that their choices did not load. */
  notes?: FilterNotes | undefined;
  onFilter: (key: FilterKey, value: string) => void;
  onClearFilter: (key: FilterKey) => void;
  /** Clears the search and every filter in one step. */
  onClearAll: () => void;
  onOpenRun: (id: string) => void;
  /** What the shortcuts under each run do: open, answer, stop, retry, read its log, copy its link. */
  actions: RunActions;
  /** Moves to a page, from 1. */
  onPageChange: (page: number) => void;
  /** Shows another number of runs per page, from the first page. */
  onPageSizeChange: (size: number) => void;
  onSetup: () => void;
  onRetry: () => void;
};

/** Below this the table drops Started by, so the title keeps its room. */
const NARROW_PX = 1000;
/** Below this the table keeps a phone's title, status and cost. */
const PHONE_PX = 560;

/**
 * Picks the table's columns by its width, not the window's, so a side panel narrows it too.
 * @param width The width of the screen's body.
 * @returns The fit.
 */
const fitOf = (width: number): Fit => {
  if (width < PHONE_PX) return 'phone';
  return width < NARROW_PX ? 'narrow' : 'wide';
};

/** J and K walk the run titles; Enter opens the focused one. */
const useRowKeys = (box: { current: HTMLDivElement | null }) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((key !== 'j' && key !== 'k') || event.metaKey || event.ctrlKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return;
      const links = [
        ...(box.current?.querySelectorAll<HTMLButtonElement>('[data-row-target]') ?? []),
      ];
      if (links.length === 0) return;
      const at = links.findIndex((link) => link === document.activeElement);
      const next = links[key === 'j' ? Math.min(at + 1, links.length - 1) : Math.max(at - 1, 0)];
      event.preventDefault();
      next?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [box]);
};

const filterBarOf = (props: RunsScreenProps, summary: string) => (
  <FilterBar
    filters={props.filters}
    choices={props.choices}
    notes={props.notes}
    onFilter={props.onFilter}
    onClear={props.onClearFilter}
    onClearAll={props.onClearAll}
    summary={summary}
  />
);

const NoMatch = (props: RunsScreenProps & { data: RunsData }) => {
  const { query, filters, data } = props;
  if (data.page.total > 0) {
    return (
      <StatePage
        figure={<Figure name="drawer" label="An empty filing drawer" />}
        title="This page is past the last run"
        action={
          <Button
            onClick={() => {
              props.onPageChange(1);
            }}
          >
            Go to the first page
          </Button>
        }
      >
        {`The list ends on page ${Math.ceil(data.page.total / data.page.size)}.`}
      </StatePage>
    );
  }
  const searched = query !== '';
  const filtered = Object.keys(filters).length > 0;
  return (
    <StatePage
      figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
      title={searched ? `No runs match “${query}”` : 'No runs match these filters'}
      action={
        <Button onClick={props.onClearAll}>
          {searched && filtered
            ? 'Clear search and filters'
            : searched
              ? 'Clear search'
              : 'Clear filters'}
        </Button>
      }
    >
      Search finds a run by its whole ticket, such as web#13.
    </StatePage>
  );
};

const RunsBody = (props: RunsScreenProps & { fit: Fit }) => {
  const { runs, query, filters } = props;
  if (runs.state === 'loading') {
    return (
      <>
        {filterBarOf(props, 'Loading')}
        <RunsSkeleton rows={14} />
      </>
    );
  }
  if (!runs.result.ok) {
    return (
      <StatePage
        figure={<Figure name="plug" label="A plug pulled from its socket" />}
        title="Runs didn’t load"
        action={<Button onClick={props.onRetry}>Retry</Button>}
      >
        The server didn’t answer. Runs keep going; nothing is lost.
      </StatePage>
    );
  }
  const data = runs.result.value;
  const narrowed = query !== '' || Object.keys(filters).length > 0 || props.tab !== 'all';
  if (data.rows.length === 0 && data.page.total === 0 && !narrowed) {
    return (
      <StatePage
        figure={<Figure name="basket" label="An empty basket" />}
        title="No runs yet"
        action={<Button onClick={props.onSetup}>Open Integrations</Button>}
      >
        Runs start from a Linear or GitHub ticket, or from the CLI.
      </StatePage>
    );
  }
  return (
    <>
      {filterBarOf(props, data.summary)}
      {data.rows.length === 0 ? (
        <NoMatch {...props} data={data} />
      ) : (
        <RunsTable
          rows={data.rows}
          fit={props.fit}
          costs={props.costs}
          onOpen={props.onOpenRun}
          actions={props.actions}
          page={data.page}
          onPageChange={props.onPageChange}
          onPageSizeChange={props.onPageSizeChange}
        />
      )}
    </>
  );
};

/** Every run, newest first: counts in the tabs, one filter row, money and time right-aligned. */
export const RunsScreen = (props: RunsScreenProps) => {
  const [box, width] = useWidth();
  const fit = fitOf(width);
  useRowKeys(box);
  const counts =
    props.runs.state === 'loaded' && props.runs.result.ok
      ? props.runs.result.value.counts
      : undefined;
  return (
    <ScreenFrame
      current="runs"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
    >
      <div ref={box} className="@container flex min-h-0 flex-1 flex-col">
        <RunsHeader
          tab={props.tab}
          onTabChange={props.onTabChange}
          counts={counts}
          query={props.query}
          onQueryChange={props.onQueryChange}
        />
        <RunsBody {...props} fit={fit} />
      </div>
    </ScreenFrame>
  );
};
