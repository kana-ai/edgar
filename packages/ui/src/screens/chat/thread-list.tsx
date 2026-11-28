import { useEffect, useRef } from 'react';
import { Button } from '#ui/button/index';
import { usePaged } from '#ui/navigation/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, Skeleton } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { GROUP, RULE, RunGroup, WorkspaceRow } from './thread-row';
import { ThreadSearch } from './thread-search';
import { type ThreadDay, type ThreadList as Threads, WORKSPACE } from './types';

export type ThreadListProps = {
  threads: Remote<Threads, 'unavailable'>;
  selected: string;
  query: string;
  onQueryChange: (query: string) => void;
  onOpen: (id: string) => void;
  onRetry: () => void;
};

/** A page-level heading under the list's h1, drawn at the section size. */
const SECTION_STATE = 'flex-none justify-start px-4 pt-7 pb-5 [&>div:first-child]:w-40';

/** J and K walk the threads, "/" jumps to the search; Enter opens the focused thread. */
const useListKeys = (
  box: { current: HTMLElement | null },
  field: { current: HTMLInputElement | null },
) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return;
      const key = event.key.toLowerCase();
      if (key === '/') {
        event.preventDefault();
        field.current?.focus();
        return;
      }
      if (key !== 'j' && key !== 'k') return;
      const rows = [...(box.current?.querySelectorAll<HTMLButtonElement>('[data-thread]') ?? [])];
      if (rows.length === 0) return;
      const at = rows.findIndex((row) => row === document.activeElement);
      event.preventDefault();
      rows[key === 'j' ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0)]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [box, field]);
};

const LoadingRows = () => (
  <output aria-busy="true" aria-label="Loading threads" className="block px-1.5">
    <Skeleton width={60} className="mx-2.5 mt-3.5 mb-2" />
    {[150, 190, 130, 170, 160, 120, 180].map((width, i) => (
      <div
        key={width}
        className={cn(
          'relative grid grid-cols-[14px_minmax(0,1fr)] gap-x-2 px-2.5 py-2',
          i > 0 && RULE,
        )}
      >
        <Skeleton width={14} className="mt-[3px] h-3.5 rounded-full" />
        <span className="flex flex-col gap-1.5 pt-1">
          <Skeleton width={width} />
          <Skeleton width={width - 30} className="h-2" />
        </span>
      </div>
    ))}
  </output>
);

/**
 * The run threads under their days, a page at a time; a day with no thread on the page drops out.
 * @param props The days, the open thread and the open handler.
 * @returns The days and the pager under them.
 */
const RunDays = ({
  days,
  selected,
  onOpen,
}: { days: readonly ThreadDay[] } & Pick<ThreadListProps, 'selected' | 'onOpen'>) => {
  const rows = days.flatMap((day) => day.rows);
  const [shown, pager] = usePaged(
    rows,
    rows.length === 1 ? 'thread' : 'threads',
    'ps-2.5 pe-0',
    'Pages of threads',
  );
  const visible = new Set(shown);
  return (
    <>
      {days.map((day) => {
        const onPage = day.rows.filter((row) => visible.has(row));
        return onPage.length === 0 ? null : (
          <RunGroup
            key={day.label}
            label={day.label}
            rows={onPage}
            selected={selected}
            onOpen={onOpen}
          />
        );
      })}
      {pager}
    </>
  );
};

const Body = ({ threads, selected, query, onQueryChange, onOpen, onRetry }: ThreadListProps) => {
  if (threads.state === 'loading') return <LoadingRows />;
  if (!threads.result.ok) {
    return (
      <StatePage
        className={SECTION_STATE}
        figure={<Figure name="plug" label="A plug pulled from its socket" />}
        title="Threads didn’t load"
        action={<Button onClick={onRetry}>Try again</Button>}
      >
        The server didn’t answer. Runs keep going.
      </StatePage>
    );
  }
  const { workspace, days } = threads.result.value;
  if (query !== '' && days.length === 0) {
    return (
      <StatePage
        className={SECTION_STATE}
        figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
        title={`No threads match “${query}”`}
        action={
          <Button
            onClick={() => {
              onQueryChange('');
            }}
          >
            Clear search
          </Button>
        }
      >
        Search covers tickets, run titles and messages.
      </StatePage>
    );
  }
  return (
    <div className="px-1.5">
      <WorkspaceRow workspace={workspace} selected={selected === WORKSPACE} onOpen={onOpen} />
      {days.length === 0 ? null : <RunDays days={days} selected={selected} onOpen={onOpen} />}
      {days.length === 0 ? (
        <>
          <p className={GROUP}>Run threads</p>
          <p className="m-0 mt-1 px-2.5 text-meta text-muted">
            Each run gets a thread when it starts.
          </p>
        </>
      ) : null}
    </div>
  );
};

/** The left column: the pinned workspace thread, then run threads grouped by the day they last moved. */
export const ThreadList = (props: ThreadListProps) => {
  const box = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useListKeys(box, field);
  return (
    <section ref={box} aria-label="Threads" className="flex min-h-0 flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center ps-4 pe-3">
        <h1 className="m-0 text-body font-medium text-ink">Chat</h1>
      </header>
      <ThreadSearch ref={field} query={props.query} onQueryChange={props.onQueryChange} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        <Body {...props} />
      </div>
    </section>
  );
};
