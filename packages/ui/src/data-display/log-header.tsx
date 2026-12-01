import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from '#ui/button/index';
import { Input } from '#ui/field/index';
import {
  ArrowDown01Icon,
  ArrowDownDoubleIcon,
  ArrowUp01Icon,
  Clock01Icon,
  Download04Icon,
  Icon,
  type IconSvgElement,
  ArrowExpand01Icon,
  ArrowShrink01Icon,
  Search01Icon,
  TextWrapIcon,
  UnfoldLessIcon,
  UnfoldMoreIcon,
} from '#ui/icon/index';
import { Tooltip, TooltipGroup } from '#ui/navigation/index';
import type { Log } from './log-state';

/** A pressed tool reads as on: lighter fill and full ink, like a held key. */
const TOOL = 'text-muted aria-pressed:bg-wash aria-pressed:text-ink';

/**
 * One icon button of the header, with its tooltip; a toggle shows whether it is on.
 * @param props Its label, icon, shortcut, pressed state and action.
 * @returns The button.
 */
const Tool = ({
  label,
  icon,
  keys,
  pressed,
  onClick,
}: {
  label: string;
  icon: IconSvgElement;
  keys?: string | undefined;
  pressed?: boolean | undefined;
  onClick: () => void;
}) => (
  <Tooltip label={label} keys={keys} side="bottom">
    <Button
      variant="quiet"
      iconOnly={{ label }}
      aria-pressed={pressed}
      startIcon={<Icon icon={icon} size={16} />}
      onClick={onClick}
      className={TOOL}
    />
  </Tooltip>
);

/**
 * The search box, its count and the moves between matches; Enter goes to the next match, Shift+Enter to the previous, Escape closes it.
 * @param props The log.
 * @returns The search controls.
 */
const SearchBox = ({ log }: { log: Log }) => {
  const count = log.search.matches.length;
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    <span className="flex items-center gap-1 max-sm:order-last max-sm:w-full">
      <Input
        type="search"
        aria-label="Search the log"
        placeholder="Search the log"
        ref={box}
        value={log.query}
        onChange={(event) => {
          log.onQuery(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            log.onQuery('');
            log.setSearching(false);
            return;
          }
          if (event.key !== 'Enter') return;
          event.preventDefault();
          log.onMove(event.shiftKey ? -1 : 1);
        }}
        className="h-7 w-56 rounded-control font-sans text-meta max-sm:flex-1"
      />
      <span
        className="min-w-18 text-center font-sans text-meta text-muted tabular-nums"
        aria-live="polite"
      >
        {log.query.trim() === ''
          ? ''
          : count === 0
            ? 'No matches'
            : `${log.search.place} of ${count}`}
      </span>
      <Tool
        label="Previous match"
        icon={ArrowUp01Icon}
        onClick={() => {
          log.onMove(-1);
        }}
      />
      <Tool
        label="Next match"
        icon={ArrowDown01Icon}
        onClick={() => {
          log.onMove(1);
        }}
      />
    </span>
  );
};

/**
 * The header bar of the log: its name and note, the search box when open, and the tools: search, timestamps, wrap, follow, expand or collapse all, download and full screen.
 * @param props The log, its title, the note and the download handler.
 * @returns The header.
 */
export const LogHeader = ({
  log,
  title,
  note,
  onDownload,
}: {
  log: Log;
  title: string;
  note: ReactNode;
  onDownload: (() => void) | undefined;
}) => (
  <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 font-sans">
    <span className="me-auto flex min-w-0 items-baseline gap-2 text-meta">
      <span className="font-medium text-ink">{title}</span>
      <span className="truncate text-muted max-sm:hidden">{note}</span>
    </span>
    {log.searching ? <SearchBox log={log} /> : null}
    <TooltipGroup delay={300}>
      <fieldset
        aria-label="Log tools"
        className="m-0 flex min-w-0 items-center gap-0.5 border-0 p-0"
      >
        <Tool
          label="Search"
          icon={Search01Icon}
          pressed={log.searching}
          onClick={() => {
            if (log.searching) log.onQuery('');
            log.setSearching(!log.searching);
          }}
        />
        <Tool
          label="Timestamps"
          icon={Clock01Icon}
          pressed={log.times}
          onClick={() => {
            log.setTimes(!log.times);
          }}
        />
        <Tool
          label="Wrap lines"
          icon={TextWrapIcon}
          pressed={log.wrap}
          onClick={() => {
            log.setWrap(!log.wrap);
          }}
        />
        <Tool
          label="Follow newest lines"
          icon={ArrowDownDoubleIcon}
          pressed={log.follow.follow}
          onClick={() => {
            log.follow.setFollow(!log.follow.follow);
          }}
        />
        <Tool
          label={log.open.everyOpen ? 'Collapse all' : 'Expand all'}
          icon={log.open.everyOpen ? UnfoldLessIcon : UnfoldMoreIcon}
          onClick={() => {
            log.open.setEvery(!log.open.everyOpen);
          }}
        />
        {onDownload === undefined ? null : (
          <Tool label="Download raw log" icon={Download04Icon} onClick={onDownload} />
        )}
        <Tool
          label={log.screen.full ? 'Exit full screen' : 'Full screen'}
          keys={log.screen.full ? 'Esc' : undefined}
          icon={log.screen.full ? ArrowShrink01Icon : ArrowExpand01Icon}
          pressed={log.screen.full}
          onClick={() => {
            log.screen.setFull(!log.screen.full);
          }}
        />
      </fieldset>
    </TooltipGroup>
  </div>
);
