import { useEffect, useLayoutEffect, useRef } from 'react';
import { Button } from '#ui/button/index';
import type { RunListItem } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { type RunSummary, SummaryPanel } from '#ui/screens/summary/index';
import { HomeHeader, type HomeFilter } from './home-header';
import { HomeSkeleton } from './home-skeleton';
import { type HomeNeed, NeedCard } from './need-card';
import { type RunGroup, RunGroups } from './run-groups';

/** The groups that show a first page and can hold more runs than it. */
export type HomeMore = 'waiting' | 'running' | 'queued' | 'finished';

export type HomeData = {
  readonly waiting: readonly RunListItem[];
  readonly running: readonly RunListItem[];
  readonly queued: { readonly items: readonly RunListItem[]; readonly note: string };
  readonly finished: { readonly items: readonly RunListItem[]; readonly cost: string };
  /** The groups holding more runs than they show; each counts with a plus and links to all of them. */
  readonly more?: Readonly<Partial<Record<HomeMore, boolean>>> | undefined;
  /** How many runs each group holds at the source, counted in its heading in place of the rows shown. */
  readonly counts?: Readonly<Partial<Record<HomeMore, number>>> | undefined;
};

export type HomeScreenProps = {
  nav: ScreenNav;
  /** Every run waiting on the signed-in person, in every project, for the sidebar. */
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  home: Remote<HomeData, 'unavailable'>;
  filter: HomeFilter;
  onFilterChange: (filter: HomeFilter) => void;
  mineCount?: number | undefined;
  /** Today's estimated spend, and the daily limit when one is set; left out for a person who may not see costs. */
  spend?: { readonly today: string; readonly limit?: string | undefined } | undefined;
  /** The project shown; every project when left out. */
  project?: string | undefined;
  /** The projects the person can see, offered by the project menu. */
  projects: readonly string[];
  /** Shows one project's runs, or every project's for undefined. */
  onProjectChange: (project: string | undefined) => void;
  /** Viewers see everything but answer and approve nothing. */
  viewer?: boolean | undefined;
  selectedKey?: string | undefined;
  onSelect: (key: string) => void;
  /** The selected run, with what it needs from you. */
  panel?: { readonly summary: RunSummary; readonly need?: HomeNeed | undefined } | undefined;
  onClosePanel: () => void;
  onOpenRun: (key: string) => void;
  onAnswer: (key: string) => void;
  onApprove: (key: string) => void;
  onDeny: (key: string) => void;
  onRetry: () => void;
  /** Opens every run of a group that holds more than its first page. */
  onSeeAll?: ((group: HomeMore) => void) | undefined;
  /** Opens Runs, from the empty states. */
  onOpenRuns: () => void;
};

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** J and K move through the rows that need a look; ⌘↵ approves, Esc denies. */
const useHomeKeys = (
  props: HomeScreenProps,
  keys: readonly string[],
  moved: { current: boolean },
) => {
  const latest = useRef({ props, keys });
  /* Refreshed after each commit so the listener reads this render's values. */
  useLayoutEffect(() => {
    latest.current = { props, keys };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.defaultPrevented) return;
      const { props: p, keys: order } = latest.current;
      const key = event.key.toLowerCase();
      if ((key === 'j' || key === 'k') && !event.metaKey && !event.ctrlKey) {
        const at = p.selectedKey === undefined ? -1 : order.indexOf(p.selectedKey);
        const next = order[key === 'j' ? Math.min(at + 1, order.length - 1) : Math.max(at - 1, 0)];
        if (next === undefined) return;
        event.preventDefault();
        moved.current = true;
        p.onSelect(next);
        return;
      }
      const need = p.panel?.need;
      if (need?.kind !== 'approval' || p.viewer === true || p.panel === undefined) return;
      if (key === 'enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        p.onApprove(p.panel.summary.key);
      } else if (key === 'escape') {
        event.preventDefault();
        p.onDeny(p.panel.summary.key);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [moved]);
};

const seeAllOf = (
  data: HomeData,
  group: HomeMore,
  onSeeAll: HomeScreenProps['onSeeAll'],
): (() => void) | undefined =>
  data.more?.[group] === true && onSeeAll !== undefined
    ? () => {
        onSeeAll(group);
      }
    : undefined;

const groupsOf = (
  data: HomeData,
  viewer: boolean,
  { onSeeAll, onOpenRuns }: Pick<HomeScreenProps, 'onSeeAll' | 'onOpenRuns'>,
): readonly RunGroup[] => [
  {
    id: 'waiting',
    label: viewer ? 'Waiting on an operator' : 'Waiting on you',
    items: data.waiting,
    count: data.counts?.waiting,
    startsOpen: true,
    onSeeAll: seeAllOf(data, 'waiting', onSeeAll),
    empty: (
      <StatePage
        size="section"
        figure={<Figure name="drawer" label="An empty filing drawer" />}
        title="Nothing needs you"
        action={<Button onClick={onOpenRuns}>Open Runs</Button>}
      >
        Questions, approvals and stuck runs land here.
      </StatePage>
    ),
  },
  {
    id: 'running',
    label: 'Running',
    items: data.running,
    count: data.counts?.running,
    startsOpen: true,
    onSeeAll: seeAllOf(data, 'running', onSeeAll),
  },
  {
    id: 'queued',
    label: 'Queued',
    items: data.queued.items,
    count: data.counts?.queued,
    end: data.queued.note,
    startsOpen: false,
    onSeeAll: seeAllOf(data, 'queued', onSeeAll),
  },
  {
    id: 'finished',
    label: 'Finished today',
    items: data.finished.items,
    count: data.counts?.finished,
    end: data.finished.cost,
    startsOpen: false,
    onSeeAll: seeAllOf(data, 'finished', onSeeAll),
  },
];

const isEmpty = (data: HomeData): boolean =>
  data.waiting.length +
    data.running.length +
    data.queued.items.length +
    data.finished.items.length ===
  0;

const HomeBody = (props: HomeScreenProps) => {
  const { home, filter } = props;
  if (home.state === 'loading') return <HomeSkeleton />;
  if (!home.result.ok) {
    return (
      <StatePage
        figure={<Figure name="plug" label="A plug pulled from its socket" />}
        title="Home didn’t load"
        action={<Button onClick={props.onRetry}>Retry</Button>}
      >
        The server didn’t answer. Runs keep going without this page.
      </StatePage>
    );
  }
  const data = home.result.value;
  if (isEmpty(data) && filter === 'mine') {
    return (
      <StatePage
        figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
        title="Nothing you started is open"
        action={
          <Button
            onClick={() => {
              props.onFilterChange('everyone');
            }}
          >
            Show everyone
          </Button>
        }
      >
        Runs you start from a ticket or the CLI show up here.
      </StatePage>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      <RunGroups
        groups={groupsOf(data, props.viewer === true, props)}
        selectedKey={props.selectedKey}
        onSelect={props.onSelect}
      />
    </div>
  );
};

/** Home: what waits on you first, then what is running, queued and finished today. */
export const HomeScreen = (props: HomeScreenProps) => {
  const { home, panel, viewer = false } = props;
  const data = home.state === 'loaded' && home.result.ok ? home.result.value : undefined;
  const keys = data === undefined ? [] : [...data.waiting, ...data.running].map((item) => item.key);
  const moved = useRef(false);
  useHomeKeys(props, keys, moved);

  /* A keyboard move puts focus on the newly selected row so the ring follows it. */
  const body = useRef<HTMLDivElement>(null);
  const selected = props.selectedKey;
  useEffect(() => {
    if (!moved.current || selected === undefined) return;
    moved.current = false;
    body.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus();
  }, [selected]);

  return (
    <ScreenFrame
      current="home"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={
        panel === undefined ? undefined : (
          <SummaryPanel
            summary={panel.summary}
            onOpenRun={() => {
              props.onOpenRun(panel.summary.key);
            }}
            onClose={props.onClosePanel}
            need={
              panel.need === undefined ? undefined : (
                <NeedCard
                  need={panel.need}
                  canAct={!viewer}
                  onAnswer={() => {
                    props.onAnswer(panel.summary.key);
                  }}
                  onApprove={() => {
                    props.onApprove(panel.summary.key);
                  }}
                  onDeny={() => {
                    props.onDeny(panel.summary.key);
                  }}
                />
              )
            }
          />
        )
      }
    >
      <HomeHeader
        filter={props.filter}
        onFilterChange={props.onFilterChange}
        mineCount={props.mineCount}
        spend={props.spend}
        project={props.project}
        projects={props.projects}
        onProjectChange={props.onProjectChange}
      />
      <div ref={body} className="flex min-h-0 flex-1 flex-col">
        <HomeBody {...props} />
      </div>
    </ScreenFrame>
  );
};
