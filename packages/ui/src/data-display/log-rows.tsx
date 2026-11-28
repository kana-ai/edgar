import { memo, type ReactNode } from 'react';
import { ArrowRight01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { type AnsiTone, ansiParts } from './log-ansi';
import {
  hitsIn,
  type LogLine,
  type LogRow,
  stageKey,
  type StageGroup,
  type ToolLine,
  toolKey,
} from './log-lines';
import { StatusIcon } from './status';
import { inlineParts, type JsonTone, jsonLine } from './transcript-text';

const JSON_TONE = {
  key: 'text-model-ink',
  string: 'text-add',
  value: 'text-run',
  mark: 'text-muted',
  plain: undefined,
} as const satisfies Record<JsonTone, string | undefined>;

const ANSI_TONE = {
  black: 'text-muted',
  red: 'text-bad',
  green: 'text-ok',
  yellow: 'text-wait',
  blue: 'text-run',
  magenta: 'text-model-ink',
  cyan: 'text-tool-ink',
  white: 'text-ink',
} as const satisfies Record<AnsiTone, string>;

const OUTCOME = {
  ok: { text: 'ok', className: 'text-ok' },
  failed: { text: 'failed', className: 'text-bad' },
  unknown: { text: 'outcome unknown', className: 'text-wait' },
} as const satisfies Record<'ok' | 'failed' | 'unknown', { text: string; className: string }>;

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset';

const CARET = 'size-3 shrink-0 text-muted motion-safe:transition-transform';

/** One styled run of a line. */
type Run = { readonly text: string; readonly className?: string | undefined };

/** What every row is told. */
export type LogRowProps = {
  row: LogRow;
  /** The row's place in the pane, for keyboard moves between groups. */
  index: number;
  open: boolean;
  times: boolean;
  query: string;
  /** The search match next and previous move to. */
  current: boolean;
  /** The line an address anchor points at. */
  lit: boolean;
  /** The pane's width, so a stage header stays in view while long lines scroll sideways. */
  width: number;
  /** True when long lines wrap; false scrolls them sideways inside the pane. */
  wrap: boolean;
  /** The row's height in pixels, as the window counted it. */
  height: number;
  onToggle: (key: string) => void;
  /** Told a line whose number was clicked, to copy it and mark its anchor. */
  onAnchor: (line: LogLine | ToolLine) => void;
  /** Told a key pressed on a group; true when it moved focus, so the key does nothing else. */
  onKey: (index: number, key: string) => boolean;
};

/**
 * Styles an agent's line: bold and inline code keep their marks as text and stand out a little.
 * @param raw The line.
 * @returns The runs.
 */
const textRuns = (raw: string): readonly Run[] =>
  inlineParts(raw).map((part) => {
    switch (part.kind) {
      case 'plain':
        return { text: part.text };
      case 'bold':
        return { text: `**${part.text}**`, className: 'font-semibold text-ink' };
      case 'code':
        return { text: `\`${part.text}\``, className: 'text-tool-ink' };
      default:
        part.kind satisfies never;
        throw new Error('unreachable');
    }
  });

/**
 * Splits a line into styled runs by its format.
 * @param line The line.
 * @returns The runs.
 */
const runsOf = (line: LogLine): readonly Run[] => {
  switch (line.format) {
    case 'json':
      return jsonLine(line.raw).map((part) => ({
        text: part.text,
        className: JSON_TONE[part.tone],
      }));
    case 'ansi':
      return ansiParts(line.raw).map((part) => ({
        text: part.text,
        className: cn(
          part.tone === undefined ? undefined : ANSI_TONE[part.tone],
          part.bold && 'font-semibold',
          part.dim && 'text-muted',
        ),
      }));
    case 'heading':
      return [{ text: line.raw, className: 'font-semibold text-ink' }];
    case 'text':
      return textRuns(line.raw);
    case 'plain':
      return [{ text: line.raw }];
    default:
      line.format satisfies never;
      throw new Error('unreachable');
  }
};

/**
 * Draws runs with each search match marked, the current one stronger.
 * @param props The runs, the search and whether this row holds the current match.
 * @returns The text.
 */
const Marked = ({
  runs,
  query,
  current,
}: {
  runs: readonly Run[];
  query: string;
  current: boolean;
}) =>
  runs.map((run, i) => (
    <span key={i} className={run.className}>
      {hitsIn(run.text, query).map((piece, j) =>
        piece.hit ? (
          <mark
            key={j}
            className={cn('rounded-[2px] text-ink', current ? 'bg-wait/55' : 'bg-wait/25')}
          >
            {piece.text}
          </mark>
        ) : (
          piece.text
        ),
      )}
    </span>
  ));

/**
 * The line number, which copies its line and puts its anchor in the address, and the clock when timestamps are on.
 * @param props The line, whether clocks show, whether the line is marked, and the anchor handler.
 * @returns The start of the row.
 */
const Gutter = ({
  line,
  times,
  lit,
  onAnchor,
}: {
  line: LogLine | ToolLine;
  times: boolean;
  lit: boolean;
  onAnchor: (line: LogLine | ToolLine) => void;
}) => (
  <span className={cn('sticky start-0 z-[1] flex shrink-0', lit ? 'bg-wait-soft' : 'bg-terminal')}>
    <button
      type="button"
      tabIndex={-1}
      aria-label={`Copy line ${line.n}`}
      onClick={() => {
        onAnchor(line);
      }}
      className={cn(
        'h-5 w-14 cursor-pointer border-0 bg-transparent p-0 pe-4 text-end font-mono text-meta leading-5 tabular-nums select-none hover-fine:hover:text-ink hover-fine:hover:underline',
        lit ? 'text-ink' : 'text-muted',
        FOCUS,
      )}
    >
      {line.n}
    </button>
    {times ? (
      <time
        className={cn('w-18 shrink-0 tabular-nums select-none', lit ? 'text-text' : 'text-muted')}
      >
        {line.time}
      </time>
    ) : null}
  </span>
);

/**
 * A stage's header: fold arrow, status, name, and its time at the end of the view.
 * @param props The stage, its place, whether it is open, the view width and the toggle.
 * @returns The header button.
 */
const StageHeader = ({
  group,
  index,
  open,
  width,
  onToggle,
  onKey,
}: LogRowProps & { group: StageGroup }) => (
  <button
    type="button"
    data-row={index}
    aria-expanded={open}
    onClick={() => {
      onToggle(stageKey(group.name));
    }}
    onKeyDown={(event) => {
      if (onKey(index, event.key)) event.preventDefault();
    }}
    style={width > 0 ? { width } : undefined}
    className={cn(
      'sticky start-0 flex h-8 min-w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-start font-sans text-meta text-ink hover-fine:hover:bg-hover',
      FOCUS,
    )}
  >
    <Icon icon={ArrowRight01Icon} size={14} className={cn(CARET, open && 'rotate-90')} />
    {group.state === undefined ? (
      <span className="size-4 shrink-0" />
    ) : (
      <StatusIcon state={group.state} />
    )}
    <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
    {group.took === undefined ? null : (
      <span className="shrink-0 text-muted tabular-nums">{group.took}</span>
    )}
  </button>
);

/**
 * A tool call's group line: fold arrow, tool, what it worked on, how it ended and how long it ran.
 * @param props The row's props for a tool line.
 * @returns The row.
 */
const ToolRow = ({
  line,
  index,
  open,
  times,
  query,
  current,
  lit,
  wrap,
  onToggle,
  onAnchor,
  onKey,
}: LogRowProps & { line: ToolLine }) => {
  const { turn } = line;
  const outcome = turn.outcome === undefined ? undefined : OUTCOME[turn.outcome];
  return (
    <div
      id={line.id}
      className={cn(
        'flex h-5 items-center',
        wrap ? 'w-full' : 'w-max min-w-full',
        lit ? 'bg-wait-soft' : current && 'bg-hover',
      )}
    >
      <Gutter line={line} times={times} lit={lit} onAnchor={onAnchor} />
      <button
        type="button"
        data-row={index}
        aria-expanded={open}
        onClick={() => {
          onToggle(toolKey(turn.id));
        }}
        onKeyDown={(event) => {
          if (onKey(index, event.key)) event.preventDefault();
        }}
        className={cn(
          'flex h-5 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 pe-4 font-mono text-meta leading-5 whitespace-pre text-text hover-fine:hover:text-ink',
          wrap && 'min-w-0 flex-1',
          FOCUS,
        )}
      >
        <Icon icon={ArrowRight01Icon} size={14} className={cn(CARET, open && 'rotate-90')} />
        <span className="shrink-0 text-tool-ink">
          <Marked runs={[{ text: turn.who }]} query={query} current={current} />
        </span>
        {turn.summary === undefined ? null : (
          <span className={cn(wrap && 'min-w-0 truncate')}>
            <Marked runs={[{ text: turn.summary }]} query={query} current={current} />
          </span>
        )}
        {outcome === undefined ? null : (
          <span className={cn('shrink-0', outcome.className)}>{outcome.text}</span>
        )}
        {turn.took === undefined ? null : (
          <span className="shrink-0 text-muted tabular-nums">{turn.took}</span>
        )}
      </button>
    </div>
  );
};

/**
 * One line of an agent's message or a tool's output, output indented under its call.
 * @param props The row's props for a line.
 * @returns The row.
 */
const LineRow = ({
  line,
  times,
  query,
  current,
  lit,
  wrap,
  height,
  onAnchor,
}: LogRowProps & { line: LogLine }) => (
  <div
    id={line.id}
    data-line={line.id}
    style={{ height }}
    className={cn(
      'flex items-start',
      wrap ? 'w-full' : 'w-max min-w-full',
      lit && 'bg-wait-soft',
      current && !lit && 'bg-hover',
    )}
  >
    <Gutter line={line} times={times} lit={lit} onAnchor={onAnchor} />
    <span
      className={cn(
        'pe-4',
        wrap ? 'min-w-0 flex-1 break-all whitespace-break-spaces' : 'whitespace-pre',
        line.tool === undefined ? 'text-ink' : 'ps-[18px] text-text',
      )}
    >
      <Marked runs={runsOf(line)} query={query} current={current} />
    </span>
  </div>
);

/**
 * Draws one row of the pane.
 * @param props The row and how to draw it.
 * @returns The stage header, tool line or line.
 */
const Row = (props: LogRowProps): ReactNode => {
  const { row } = props;
  switch (row.kind) {
    case 'stage':
      return <StageHeader {...props} group={row.group} />;
    case 'tool':
      return <ToolRow {...props} line={row} />;
    case 'line':
      return <LineRow {...props} line={row} />;
    default:
      row satisfies never;
      throw new Error('unreachable');
  }
};

/** One row of the pane; a row redraws only when its own props change, so a scroll or a live refresh redraws little. */
export const LogRowView = memo(Row);
