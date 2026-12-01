import { type ReactNode, useLayoutEffect } from 'react';
import { ArrowDown01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { LogStage, Turn } from './log-lines';
import { LogHeader } from './log-header';
import { LogRowView } from './log-rows';
import { keyOf, type Log, useLog } from './log-state';
import { LINE_HEIGHT, windowOf } from './log-window';

export type { LogStage, Turn } from './log-lines';

export type TranscriptProps = {
  turns: readonly Turn[];
  /** What is known of each stage, by the name its turns carry. */
  stages?: Readonly<Record<string, LogStage>> | undefined;
  /** A live run follows its newest line from the start, and the pane announces new lines. */
  live?: boolean | undefined;
  /** Set while later pages of the log still load. */
  loading?: boolean | undefined;
  /** Whether timestamps start shown; they do when left out. */
  times?: boolean | undefined;
  /** The log's name in its header; "Log" when left out. */
  title?: string | undefined;
  /** The quiet words after the log's name, e.g. how secrets are kept. */
  note?: ReactNode;
  /** Saves the whole log as a file. */
  onDownload?: (() => void) | undefined;
  /** Told a line's text when its number is clicked, to copy it. */
  onCopy?: ((text: string) => void) | undefined;
  className?: string | undefined;
};

/** The view height used before the pane is measured, e.g. while rendering on the server. */
const FALLBACK_HEIGHT = 640;

/**
 * The rows in view, with room above and below standing in for the rest.
 * @param props The log.
 * @returns The rows.
 */
const Rows = ({ log }: { log: Log }) => {
  const { view, rows, open, search } = log;
  const win = windowOf(log.offsets, view.top, view.height > 0 ? view.height : FALLBACK_HEIGHT);
  return (
    <>
      <div style={{ height: win.before }} aria-hidden="true" />
      {rows.slice(win.start, win.end).map((row, k) => {
        const index = win.start + k;
        const key = keyOf(row);
        return (
          <LogRowView
            key={row.kind === 'stage' ? `:${row.id}` : row.id}
            row={row}
            index={index}
            open={key === undefined ? false : open.isOpen(key)}
            times={log.times}
            query={log.query}
            current={index === search.current}
            lit={row.kind !== 'stage' && row.id === log.lit}
            width={view.width}
            wrap={log.wrap}
            height={log.heightOf(row)}
            onToggle={open.onToggle}
            onAnchor={log.onAnchor}
            onKey={log.onKey}
          />
        );
      })}
      <div style={{ height: win.after }} aria-hidden="true" />
    </>
  );
};

/**
 * Records the lines drawn taller than their counted height, so the rows below move down instead of overlapping.
 * @param log The log.
 */
const useOverflow = (log: Log): void => {
  const { pane, taller, rows, view, wrap } = log;
  useLayoutEffect(() => {
    if (!wrap) return;
    for (const el of pane.current?.querySelectorAll<HTMLElement>('[data-line]') ?? []) {
      const id = el.dataset['line'];
      const lines = Math.ceil((el.scrollHeight - 0.5) / LINE_HEIGHT);
      if (id !== undefined && lines * LINE_HEIGHT > el.offsetHeight) {
        taller.record(id, lines * LINE_HEIGHT);
      }
    }
  }, [pane, taller, rows, view, wrap]);
};

/**
 * The dark pane in both themes: the log region, a quiet line while later pages load or when nothing shows, and Jump to newest once scrolled up.
 * @param props The log, its name for screen readers, and whether later pages still load.
 * @returns The pane.
 */
const LogPane = ({ log, label, loading }: { log: Log; label: string; loading: boolean }) => {
  useOverflow(log);
  const { pane, probe, wrap } = log;
  const live = log.follow.follow ? 'polite' : 'off';
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        aria-hidden="true"
        className="pointer-events-none invisible absolute start-0 top-0 size-0 overflow-hidden"
      >
        <span ref={probe} className="font-mono text-meta whitespace-pre">
          {'0'.repeat(100)}
        </span>
      </div>
      <div
        ref={pane}
        role="log"
        aria-label={label}
        aria-live={live}
        onScroll={(event) => {
          log.follow.onScroll(event.currentTarget);
          log.measure();
        }}
        className={cn(
          'relative min-h-0 flex-1 py-2 font-mono text-meta leading-5 text-text',
          wrap ? 'overflow-x-hidden overflow-y-auto' : 'overflow-auto',
        )}
      >
        <Rows log={log} />
        {log.rows.length === 0 ? (
          <p className="m-0 px-3 py-1 font-sans text-muted">
            {log.query.trim() === '' ? 'No output yet' : 'No line matches the search'}
          </p>
        ) : null}
        {loading ? (
          <p className="m-0 px-3 py-1 font-sans text-muted">Loading the rest of the log</p>
        ) : null}
      </div>
      {log.follow.follow || log.follow.atEnd ? null : (
        <button
          type="button"
          onClick={() => {
            log.follow.setFollow(true);
          }}
          className="absolute end-4 bottom-3 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-pill border-0 bg-panel px-3 font-sans text-meta text-ink shadow-pop outline-none hover-fine:hover:bg-wash focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon icon={ArrowDown01Icon} size={14} />
          Jump to newest
        </button>
      )}
    </div>
  );
};

/**
 * The run's log, like a CI job log: a dark terminal in both themes with a header of tools, one fold per stage in run order, tool calls as nested folds, numbered lines that copy and anchor, search, timestamps, wrap, follow, download and full screen; only the rows in view are drawn.
 * @param props The turns, what is known of each stage, live and loading flags, the title and note, and the download and copy handlers.
 * @returns The log.
 */
export const Transcript = (props: TranscriptProps) => {
  const log = useLog(props);
  const { full } = log.screen;
  return (
    <div
      data-full={full || undefined}
      className={cn(
        'dark flex min-h-96 flex-col overflow-hidden bg-terminal text-text',
        full ? 'fixed inset-0 z-50 h-dvh' : 'min-h-0 flex-1 rounded-card ring-1 ring-line',
        props.className,
      )}
    >
      <LogHeader
        log={log}
        title={props.title ?? 'Log'}
        note={props.note}
        onDownload={props.onDownload}
      />
      <LogPane log={log} label={props.title ?? 'Run log'} loading={props.loading ?? false} />
    </div>
  );
};
